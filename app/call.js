let myCamera = null
let myScreen = null

const getCamera = async () => {
    if (myCamera) return myCamera
    myCamera = await navigator.mediaDevices.getUserMedia({video: true, audio: false})
    return myCamera
}

const stopCamera = () => {
    myCamera?.getTracks().forEach(t => t.stop())
    myCamera = null
    const el = document.getElementById('local-camera')
    if (el) {
        el.pause()
        el.srcObject = null
    }
}

const stopScreen = () => {
    myScreen?.getTracks().forEach(t => t.stop())
    myScreen = null
}

const CALL_SETTINGS = {
    iceServers: [
        {urls: 'stun:stun.l.google.com:19302'},
        {urls: 'turn:77.37.49.7:3478', username: 'user', credential: 'pass'}
    ]
}

const MAX_TRIES = 5

class Call {
    connection = null
    soundStream = null
    cameraSender = null
    theirScreen = null
    theirCameraId = null
    theirStream = null
    muted = false
    needNewOffer = false
    needRestart = false
    isTalking = false
    talkTimer = null
    time = 0
    timeTimer = null
    myAddresses = []
    theirAddresses = []
    sharingMyScreen = false
    goSecond = false
    sendingOffer = false
    skipOffer = false
    closed = false
    savedOffer = null
    accepted = false
    nextTask = Promise.resolve()
    tries = 0
    tryTimer = null
    log = () => {}

    constructor(send, status, videoId, options = {}) {
        this.send = send
        this.status = status || (() => {})
        this.videoId = videoId
        this.goSecond = !!options.goSecond
        this.log = options.log || (() => {})
        this.connection = new RTCPeerConnection(CALL_SETTINGS)
        this.connection.onconnectionstatechange = () => {
            const state = this.connection ? this.connection.connectionState : 'closed'
            this.log('connection state: ' + state)
            if (state === 'connected') {
                this.resetTries()
                this.onConnected()
            } else if (state === 'disconnected') {
                this.tryAgainLater(3000)
            } else if (state === 'failed') {
                this.tryAgainLater(0)
            }
        }
        this.connection.onicecandidate = event => {
            if (!event || !event.candidate) return
            if (this.connection && this.connection.remoteDescription) {
                this.send('call_candidate', event.candidate)
            } else {
                this.myAddresses.push(event.candidate)
            }
        }
        this.connection.oniceconnectionstatechange = () => {
            const state = this.connection ? this.connection.iceConnectionState : 'closed'
            this.log('network state: ' + state)
        }
        this.connection.ontrack = event => this.playStream(event)
    }

    addTask(job) {
        this.nextTask = this.nextTask.then(job).catch(error => this.showError('task', error))
        return this.nextTask
    }

    showError(where, error) {
        const text = (error && (error.stack || error.message || error.name)) || String(error)
        this.log(where + ' error: ' + text)
        this.status('error', text)
    }

    startCall() {
        return this.addTask(async () => {
            try {
                await this.addMyTracks()
                const offer = await this.connection.createOffer({
                    offerToReceiveAudio: true,
                    offerToReceiveVideo: true
                })
                await this.connection.setLocalDescription(offer)
                this.status('call_start', 'Ждём ответа...')
                this.send('call_start', this.connection.localDescription)
            } catch (error) {
                this.showError('start call', error)
            }
        })
    }

    getMessage(data) {
        return this.addTask(() => this.readMessage(data))
    }

    async readMessage(data) {
        if (data.type === 'call_stop') return this.stopCall()
        if (data.type === 'video_stop') {
            this.theirScreen = null
            this.status('video_stop')
            return
        }
        if (data.type === 'camera_state') {
            this.theirCameraId = data.message && data.message.on ? data.message.streamId : null
            return
        }
        if (this.closed || !this.connection) return
        const connection = this.connection
        try {
            if (data.type === 'call_start' && !this.accepted) {
                this.savedOffer = data.message
                this.status('call_incoming')
                return
            }
            if (data.type === 'call_start' || data.type === 'call_offer') {
                const bothSending = this.sendingOffer || connection.signalingState !== 'stable'
                if (bothSending && !this.goSecond) {
                    this.skipOffer = true
                    this.log('skipped double offer')
                    if (connection.localDescription) this.send('call_offer', connection.localDescription)
                    return
                }
                this.skipOffer = false
                await connection.setRemoteDescription(data.message)
                if (data.type === 'call_start') await this.addMyTracks()
                await connection.setLocalDescription(await connection.createAnswer())
                this.status('call_connecting', 'Подключение...')
                this.send('call_answer', connection.localDescription)
                await this.sendAddresses()
            } else if (data.type === 'call_answer') {
                if (connection.signalingState === 'have-local-offer') {
                    this.status('call_connecting', 'Подключение...')
                    await connection.setRemoteDescription(data.message)
                    await this.sendAddresses()
                }
            } else if (data.type === 'call_candidate') {
                if (connection.remoteDescription) {
                    try {
                        await connection.addIceCandidate(data.message)
                    } catch (error) {
                        if (!this.skipOffer) throw error
                    }
                } else {
                    this.theirAddresses.push(data.message)
                }
            }
        } catch (error) {
            this.showError('message ' + data.type, error)
        }
        await this.sendWaitingOffer()
    }

    answerCall() {
        return this.addTask(async () => {
            const offer = this.savedOffer
            if (!offer) return
            this.savedOffer = null
            this.accepted = true
            const connection = this.connection
            try {
                this.status('call_connecting', 'Подключение...')
                await connection.setRemoteDescription(offer)
                await this.addMyTracks()
                await connection.setLocalDescription(await connection.createAnswer())
                this.send('call_answer', connection.localDescription)
                await this.sendAddresses()
            } catch (error) {
                this.showError('answer', error)
            }
        })
    }

    async addMyTracks() {
        if (this.soundStream) return
        this.soundStream = await navigator.mediaDevices.getUserMedia({audio: true})
        this.soundStream.getTracks().forEach(track => {
            track.enabled = !this.muted
            this.connection.addTrack(track, this.soundStream)
        })
        if (myCamera) {
            this.cameraSender = this.connection.addTrack(myCamera.getVideoTracks()[0], myCamera)
            this.send('camera_state', {on: true, streamId: myCamera.id})
        }
    }

    async sendAddresses() {
        this.myAddresses.forEach(address => this.send('call_candidate', address))
        this.myAddresses = []
        for (const address of this.theirAddresses) {
            try {
                await this.connection.addIceCandidate(address)
            } catch (error) {
                this.log('add address failed: ' + ((error && error.message) || error))
            }
        }
        this.theirAddresses = []
    }

    async sendWaitingOffer() {
        const connection = this.connection
        if (!this.needNewOffer || this.closed || !connection || connection.signalingState !== 'stable') return
        this.needNewOffer = false
        const restart = this.needRestart
        this.needRestart = false
        await this.sendNewOfferNow(restart)
    }

    sendNewOffer(restart = false) {
        return this.addTask(() => this.sendNewOfferNow(restart))
    }

    async sendNewOfferNow(restart = false) {
        if (this.closed || !this.connection) return
        if (this.sendingOffer || this.connection.signalingState !== 'stable') {
            this.needNewOffer = true
            this.needRestart = this.needRestart || restart
            return
        }
        this.sendingOffer = true
        try {
            const offer = await this.connection.createOffer({
                offerToReceiveAudio: true,
                offerToReceiveVideo: true,
                iceRestart: !!restart
            })
            await this.connection.setLocalDescription(offer)
            this.send('call_offer', this.connection.localDescription)
        } catch (error) {
            this.showError('new offer', error)
        } finally {
            this.sendingOffer = false
        }
    }

    onConnected() {
        if (!this.timeTimer) {
            this.timeTimer = setInterval(() => {
                this.time++
                const minutes = String(Math.floor(this.time / 60)).padStart(2, '0')
                const seconds = String(this.time % 60).padStart(2, '0')
                this.status('call_duration', minutes + ':' + seconds)
            }, 1000)
        }
        this.status('call_connected', 'Подключено')
    }

    playStream(event) {
        if (event.track.kind === 'audio') {
            if (event.streams && event.streams[0]) {
                this.addTheirTrack(event.track)
                this.status('audio_play')
                this.startSoundCheck(event.streams[0])
            }
        } else if (event.track.kind === 'video') {
            const stream = (event.streams && event.streams[0]) || new MediaStream([event.track])
            if (this.theirCameraId && stream.id === this.theirCameraId) {
                this.addTheirTrack(event.track)
                this.status('camera_play')
                return
            }
            this.theirScreen = stream
            this.status('video_play', stream)
            event.track.onended = () => {
                this.theirScreen = null
                this.status('video_stop')
            }
        }
    }

    addTheirTrack(track) {
        if (!this.theirStream) this.theirStream = new MediaStream()
        if (!this.theirStream.getTracks().some(t => t.id === track.id)) this.theirStream.addTrack(track)
        const el = document.getElementById(this.videoId)
        if (el && el.srcObject !== this.theirStream) {
            el.srcObject = this.theirStream
            el.play().catch(() => {})
        }
    }

    startSoundCheck(stream) {
        const ctx = new (window.AudioContext || window.webkitAudioContext)()
        const meter = ctx.createAnalyser()
        meter.fftSize = 512
        ctx.createMediaStreamSource(stream).connect(meter)
        const count = meter.frequencyBinCount
        const levels = new Uint8Array(count)
        const quiet = () => {
            this.isTalking = false
            this.status('audio_stop')
        }
        const checkLevel = () => {
            if (!this.connection) return
            meter.getByteFrequencyData(levels)
            const level = levels.reduce((acc, val) => acc + val, 0) / count
            if (level > 25) {
                if (!this.isTalking) {
                    this.isTalking = true
                    this.status('audio_start')
                }
                clearTimeout(this.talkTimer)
                this.talkTimer = setTimeout(quiet, 1000)
            } else if (this.isTalking && !this.talkTimer) {
                this.talkTimer = setTimeout(quiet, 1000)
            }
            requestAnimationFrame(checkLevel)
        }
        checkLevel()
    }

    changeMute() {
        const track = this.soundStream?.getAudioTracks()[0]
        if (!track) return
        track.enabled = !track.enabled
        this.status(track.enabled ? 'audio_unmute' : 'audio_mute')
    }

    setMute(muted) {
        this.muted = muted
        if (this.soundStream) this.soundStream.getAudioTracks().forEach(track => track.enabled = !muted)
        this.send('audio_state', {muted})
    }

    async cameraOn() {
        if (!this.connection) return
        try {
            const stream = await getCamera()
            const track = stream.getVideoTracks()[0]
            this.send('camera_state', {on: true, streamId: stream.id})
            if (this.cameraSender) {
                await this.cameraSender.replaceTrack(track)
            } else {
                this.cameraSender = this.connection.addTrack(track, stream)
                await this.sendNewOffer()
            }
            this.status('camera_start')
        } catch (error) {
            this.status('camera_error', error.name)
        }
    }

    cameraOff() {
        if (this.cameraSender) this.cameraSender.replaceTrack(null)
        this.send('camera_state', {on: false})
        this.status('camera_stop')
    }

    async shareScreen() {
        try {
            if (!this.connection || !myScreen) return
            const screenTrack = myScreen.getVideoTracks()[0]
            this.sharingMyScreen = true
            const sender = this.getScreenSender()
            if (sender) await sender.replaceTrack(screenTrack)
            else this.connection.addTrack(screenTrack, myScreen)
            await this.sendNewOffer()
            this.status('video_start')
        } catch (error) {
            this.sharingMyScreen = false
            this.status('share_error', error.toString())
        }
    }

    getScreenSender() {
        return this.connection.getSenders().find(s => s.track && s.track.kind === 'video' && s !== this.cameraSender)
    }

    removeMyScreen({tellThem = false} = {}) {
        if (this.connection && this.sharingMyScreen) {
            const sender = this.getScreenSender()
            if (sender) this.connection.removeTrack(sender)
            if (tellThem) this.send('video_stop', {})
            this.status('video_stop')
        }
        this.sharingMyScreen = false
    }

    stopShare() {
        if (this.sharingMyScreen) this.removeMyScreen({tellThem: true})
    }

    resetTries() {
        this.tries = 0
        if (this.tryTimer) {
            clearTimeout(this.tryTimer)
            this.tryTimer = null
        }
    }

    tryAgainLater(delay) {
        if (this.closed || !this.connection || this.tryTimer) return
        if (this.tries >= MAX_TRIES) {
            this.log('stopped trying after ' + this.tries + ' tries')
            this.stopCall()
            return
        }
        const wait = delay || Math.min(8000, 1000 * Math.pow(2, this.tries))
        this.log('try again in ' + wait + 'ms')
        this.tryTimer = setTimeout(() => {
            this.tryTimer = null
            this.startAgain()
        }, wait)
    }

    async startAgain() {
        if (this.closed || !this.connection) return
        this.tries++
        this.log('restart try ' + this.tries)
        this.status('reconnecting', 'Восстановление соединения...')
        try {
            this.connection.restartIce()
        } catch (error) {
            this.log('start again failed: ' + ((error && error.message) || error))
        }
        await this.sendNewOffer(true)
        if (!this.connection) return
        if (this.connection.connectionState === 'connected') {
            this.resetTries()
            return
        }
        if (!this.tryTimer) this.tryAgainLater()
    }

    resumeCall() {
        this.resetTries()
        if (this.closed || !this.connection) return
        this.startAgain()
    }

    endCall() {
        this.stopCall()
        this.send('call_stop')
    }

    stopCall() {
        if (this.closed) return
        this.closed = true
        this.resetTries()
        this.needNewOffer = false
        this.needRestart = false
        this.soundStream?.getTracks().forEach(track => track.stop())
        const el = document.getElementById(this.videoId)
        if (el) {
            el.pause()
            el.srcObject = null
        }
        try {
            this.connection?.close()
        } catch (_) {
        }
        clearTimeout(this.talkTimer)
        clearInterval(this.timeTimer)
        Object.assign(this, {
            connection: null,
            soundStream: null,
            cameraSender: null,
            theirStream: null,
            theirScreen: null,
            theirCameraId: null,
            sharingMyScreen: false,
            time: 0,
            myAddresses: [],
            theirAddresses: [],
            talkTimer: null,
            timeTimer: null
        })
        this.status('call_stop')
    }
}
