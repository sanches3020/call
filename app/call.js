let localCameraStream = null
let localScreenStream = null

const getLocalCamera = async () => {
    if (localCameraStream) return localCameraStream
    localCameraStream = await navigator.mediaDevices.getUserMedia({video: true, audio: false})
    return localCameraStream
}

const stopLocalCamera = () => {
    localCameraStream?.getTracks().forEach(t => t.stop())
    localCameraStream = null
    const el = document.getElementById('local-camera')
    if (el) {
        el.pause()
        el.srcObject = null
    }
}

const stopLocalScreen = () => {
    localScreenStream?.getTracks().forEach(t => t.stop())
    localScreenStream = null
}

const RTC_CONFIG = {
    iceServers: [
        {urls: 'stun:stun.l.google.com:19302'},
        {urls: 'turn:77.37.49.7:3478', username: 'user', credential: 'pass'}
    ]
}

const MAX_RECOVERY_ATTEMPTS = 5

class Call {
    constructor(send, status, peerElementId, options = {}) {
        Object.assign(this, {
            peer: null,
            audioStream: null,
            send: send,
            status: status || (() => {}),
            peerElementId: peerElementId,
            cameraSender: null,
            remoteScreenStream: null,
            remoteCameraStreamId: null,
            peerStream: null,
            muted: false,
            pendingRenegotiate: false,
            pendingIceRestart: false,
            isSpeaking: false,
            speakTimeout: null,
            duration: 0,
            durationTimer: null,
            localCandidates: [],
            remoteCandidates: [],
            isLocalScreenShare: false,
            polite: !!options.polite,
            makingOffer: false,
            ignoreOffer: false,
            closed: false,
            pendingOffer: null,
            accepted: false,
            signalQueue: Promise.resolve(),
            reconnectAttempts: 0,
            reconnectTimer: null,
            log: options.log || (() => {})
        })
        this.peer = new RTCPeerConnection(RTC_CONFIG)
        this.peer.onconnectionstatechange = () => {
            const state = this.peer ? this.peer.connectionState : 'closed'
            this.log('connection state: ' + state)
            if (state === 'connected') {
                this.resetRecovery()
                this.callConnected()
            } else if (state === 'disconnected') {
                this.scheduleRecovery(3000)
            } else if (state === 'failed') {
                this.scheduleRecovery(0)
            }
        }
        this.peer.onicecandidate = event => {
            if (!event || !event.candidate) return
            if (this.peer && this.peer.remoteDescription) this.send('call_candidate', event.candidate)
            else this.localCandidates.push(event.candidate)
        }
        this.peer.oniceconnectionstatechange = () => {
            const state = this.peer ? this.peer.iceConnectionState : 'closed'
            this.log('ice state: ' + state)
        }
        this.peer.ontrack = event => this.streamPlay(event)
    }

    enqueue(task) {
        this.signalQueue = this.signalQueue.then(task).catch(error => this.reportError('signaling', error))
        return this.signalQueue
    }

    reportError(context, error) {
        const detail = (error && (error.stack || error.message || error.name)) || String(error)
        this.log(context + ' error: ' + detail)
        this.status('error', detail)
    }

    async flushCandidates() {
        this.localCandidates.forEach(candidate => this.send('call_candidate', candidate))
        this.localCandidates = []
        for (const candidate of this.remoteCandidates) {
            try {
                await this.peer.addIceCandidate(candidate)
            } catch (error) {
                this.log('addIceCandidate failed: ' + ((error && error.message) || error))
            }
        }
        this.remoteCandidates = []
    }

    addPeerTrack(track) {
        if (!this.peerStream) this.peerStream = new MediaStream()
        if (!this.peerStream.getTracks().some(t => t.id === track.id)) this.peerStream.addTrack(track)
        const el = document.getElementById(this.peerElementId)
        if (el && el.srcObject !== this.peerStream) {
            el.srcObject = this.peerStream
            el.play().catch(() => {})
        }
    }

    streamPlay(event) {
        if (event.track.kind === 'audio') {
            if (event.streams && event.streams[0]) {
                this.addPeerTrack(event.track)
                this.status('audio_play')
                this.initAudioAnalyser(event.streams[0])
            }
        } else if (event.track.kind === 'video') {
            const stream = (event.streams && event.streams[0]) || new MediaStream([event.track])
            if (this.remoteCameraStreamId && stream.id === this.remoteCameraStreamId) {
                this.addPeerTrack(event.track)
                this.status('camera_play')
                return
            }
            this.remoteScreenStream = stream
            this.status('video_play', stream)
            event.track.onended = () => {
                this.remoteScreenStream = null
                this.status('video_stop')
            }
        }
    }

    async addLocalTracks() {
        if (this.audioStream) return
        this.audioStream = await navigator.mediaDevices.getUserMedia({audio: true})
        this.audioStream.getTracks().forEach(track => {
            track.enabled = !this.muted
            this.peer.addTrack(track, this.audioStream)
        })
        if (localCameraStream) {
            this.cameraSender = this.peer.addTrack(localCameraStream.getVideoTracks()[0], localCameraStream)
            this.send('camera_state', {on: true, streamId: localCameraStream.id})
        }
    }

    callStart() {
        return this.enqueue(async () => {
            try {
                await this.addLocalTracks()
                const offer = await this.peer.createOffer({offerToReceiveAudio: true, offerToReceiveVideo: true})
                await this.peer.setLocalDescription(offer)
                this.status('call_start', 'Ждём ответа...')
                this.send('call_start', this.peer.localDescription)
            } catch (error) {
                this.reportError('call start', error)
            }
        })
    }

    messageReceive(data) {
        return this.enqueue(() => this.processMessage(data))
    }

    accept() {
        return this.enqueue(async () => {
            const offer = this.pendingOffer
            if (!offer) return
            this.pendingOffer = null
            this.accepted = true
            const pc = this.peer
            try {
                this.status('call_connecting', 'Подключение...')
                await pc.setRemoteDescription(offer)
                await this.addLocalTracks()
                await pc.setLocalDescription(await pc.createAnswer())
                this.send('call_answer', pc.localDescription)
                await this.flushCandidates()
            } catch (error) {
                this.reportError('accept', error)
            }
        })
    }

    async processMessage(data) {
        if (data.type === 'call_stop') return this.callStop()
        if (data.type === 'video_stop') {
            this.remoteScreenStream = null
            this.status('video_stop')
            return
        }
        if (data.type === 'camera_state') {
            this.remoteCameraStreamId = data.message && data.message.on ? data.message.streamId : null
            return
        }
        if (this.closed || !this.peer) return
        const pc = this.peer
        try {
            if (data.type === 'call_start' && !this.accepted) {
                this.pendingOffer = data.message
                this.status('call_incoming')
                return
            }
            if (data.type === 'call_start' || data.type === 'call_offer') {
                const collision = this.makingOffer || pc.signalingState !== 'stable'
                if (collision && !this.polite) {
                    this.ignoreOffer = true
                    this.log('ignored colliding offer')
                    if (pc.localDescription) this.send('call_offer', pc.localDescription)
                    return
                }
                this.ignoreOffer = false
                await pc.setRemoteDescription(data.message)
                if (data.type === 'call_start') await this.addLocalTracks()
                await pc.setLocalDescription(await pc.createAnswer())
                this.status('call_connecting', 'Подключение...')
                this.send('call_answer', pc.localDescription)
                await this.flushCandidates()
            } else if (data.type === 'call_answer') {
                if (pc.signalingState === 'have-local-offer') {
                    this.status('call_connecting', 'Подключение...')
                    await pc.setRemoteDescription(data.message)
                    await this.flushCandidates()
                }
            } else if (data.type === 'call_candidate') {
                if (pc.remoteDescription) {
                    try {
                        await pc.addIceCandidate(data.message)
                    } catch (error) {
                        if (!this.ignoreOffer) throw error
                    }
                } else {
                    this.remoteCandidates.push(data.message)
                }
            }
        } catch (error) {
            this.reportError('signal ' + data.type, error)
        }
        await this.flushPending()
    }

    async flushPending() {
        if (!this.pendingRenegotiate || this.closed || !this.peer || this.peer.signalingState !== 'stable') return
        this.pendingRenegotiate = false
        const iceRestart = this.pendingIceRestart
        this.pendingIceRestart = false
        await this.renegotiateNow(iceRestart)
    }

    callConnected() {
        if (!this.durationTimer) {
            this.durationTimer = setInterval(() => {
                this.duration++
                const minutes = String(Math.floor(this.duration / 60)).padStart(2, '0')
                const seconds = String(this.duration % 60).padStart(2, '0')
                this.status('call_duration', minutes + ':' + seconds)
            }, 1000)
        }
        this.status('call_connected', 'Подключено')
    }

    toggleMute() {
        const track = this.audioStream?.getAudioTracks()[0]
        if (!track) return
        track.enabled = !track.enabled
        this.status(track.enabled ? 'audio_unmute' : 'audio_mute')
    }

    setMuted(muted) {
        this.muted = muted
        if (this.audioStream) this.audioStream.getAudioTracks().forEach(track => track.enabled = !muted)
        this.send('audio_state', {muted})
    }

    async enableCamera() {
        if (!this.peer) return
        try {
            const stream = await getLocalCamera()
            const track = stream.getVideoTracks()[0]
            this.send('camera_state', {on: true, streamId: stream.id})
            if (this.cameraSender) {
                await this.cameraSender.replaceTrack(track)
            } else {
                this.cameraSender = this.peer.addTrack(track, stream)
                await this.renegotiate()
            }
            this.status('camera_start')
        } catch (error) {
            this.status('camera_error', error.name)
        }
    }

    disableCamera() {
        if (this.cameraSender) this.cameraSender.replaceTrack(null)
        this.send('camera_state', {on: false})
        this.status('camera_stop')
    }

    renegotiate(iceRestart = false) {
        return this.enqueue(() => this.renegotiateNow(iceRestart))
    }

    async renegotiateNow(iceRestart = false) {
        if (this.closed || !this.peer) return
        if (this.makingOffer || this.peer.signalingState !== 'stable') {
            this.pendingRenegotiate = true
            this.pendingIceRestart = this.pendingIceRestart || iceRestart
            return
        }
        this.makingOffer = true
        try {
            const offer = await this.peer.createOffer({
                offerToReceiveAudio: true,
                offerToReceiveVideo: true,
                iceRestart: !!iceRestart
            })
            await this.peer.setLocalDescription(offer)
            this.send('call_offer', this.peer.localDescription)
        } catch (error) {
            this.reportError('renegotiate', error)
        } finally {
            this.makingOffer = false
        }
    }

    resetRecovery() {
        this.reconnectAttempts = 0
        if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer)
            this.reconnectTimer = null
        }
    }

    scheduleRecovery(delay) {
        if (this.closed || !this.peer || this.reconnectTimer) return
        if (this.reconnectAttempts >= MAX_RECOVERY_ATTEMPTS) {
            this.log('recovery failed after ' + this.reconnectAttempts + ' attempts')
            this.callStop()
            return
        }
        const wait = delay || Math.min(8000, 1000 * Math.pow(2, this.reconnectAttempts))
        this.log('recovery scheduled in ' + wait + 'ms')
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null
            this.restartConnection()
        }, wait)
    }

    async restartConnection() {
        if (this.closed || !this.peer) return
        this.reconnectAttempts++
        this.log('ice restart attempt ' + this.reconnectAttempts)
        this.status('reconnecting', 'Восстановление соединения...')
        try {
            this.peer.restartIce()
        } catch (error) {
            this.log('restartIce failed: ' + ((error && error.message) || error))
        }
        await this.renegotiate(true)
        if (!this.peer) return
        if (this.peer.connectionState === 'connected') {
            this.resetRecovery()
            return
        }
        if (!this.reconnectTimer) this.scheduleRecovery()
    }

    resume() {
        this.resetRecovery()
        if (this.closed || !this.peer) return
        this.restartConnection()
    }

    screenSender() {
        return this.peer.getSenders().find(s => s.track && s.track.kind === 'video' && s !== this.cameraSender)
    }

    cleanupLocalScreen({notifyRemote = false} = {}) {
        if (this.peer && this.isLocalScreenShare) {
            const sender = this.screenSender()
            if (sender) this.peer.removeTrack(sender)
            if (notifyRemote) this.send('video_stop', {})
            this.status('video_stop')
        }
        this.isLocalScreenShare = false
    }

    async shareScreen() {
        try {
            if (!this.peer || !localScreenStream) return
            const screenTrack = localScreenStream.getVideoTracks()[0]
            this.isLocalScreenShare = true
            const videoSender = this.screenSender()
            if (videoSender) await videoSender.replaceTrack(screenTrack)
            else this.peer.addTrack(screenTrack, localScreenStream)
            await this.renegotiate()
            this.status('video_start')
        } catch (error) {
            this.isLocalScreenShare = false
            this.status('share_error', error.toString())
        }
    }

    stopScreenShare() {
        if (this.isLocalScreenShare) this.cleanupLocalScreen({notifyRemote: true})
    }

    initAudioAnalyser(stream) {
        const ctx = new (window.AudioContext || window.webkitAudioContext)()
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 512
        ctx.createMediaStreamSource(stream).connect(analyser)
        const bufferLength = analyser.frequencyBinCount
        const dataArray = new Uint8Array(bufferLength)
        const stop = () => {
            this.isSpeaking = false
            this.status('audio_stop')
        }
        const checkVolume = () => {
            if (!this.peer) return
            analyser.getByteFrequencyData(dataArray)
            const average = dataArray.reduce((acc, val) => acc + val, 0) / bufferLength
            if (average > 25) {
                if (!this.isSpeaking) {
                    this.isSpeaking = true
                    this.status('audio_start')
                }
                clearTimeout(this.speakTimeout)
                this.speakTimeout = setTimeout(stop, 1000)
            } else if (this.isSpeaking && !this.speakTimeout) {
                this.speakTimeout = setTimeout(stop, 1000)
            }
            requestAnimationFrame(checkVolume)
        }
        checkVolume()
    }

    hangup() {
        this.callStop()
        this.send('call_stop')
    }

    callStop() {
        if (this.closed) return
        this.closed = true
        this.resetRecovery()
        this.pendingRenegotiate = false
        this.pendingIceRestart = false
        this.audioStream?.getTracks().forEach(track => track.stop())
        const el = document.getElementById(this.peerElementId)
        if (el) {
            el.pause()
            el.srcObject = null
        }
        try {
            this.peer?.close()
        } catch (_) {
        }
        clearTimeout(this.speakTimeout)
        clearInterval(this.durationTimer)
        Object.assign(this, {
            peer: null,
            audioStream: null,
            cameraSender: null,
            peerStream: null,
            remoteScreenStream: null,
            remoteCameraStreamId: null,
            isLocalScreenShare: false,
            duration: 0,
            localCandidates: [],
            remoteCandidates: [],
            speakTimeout: null,
            durationTimer: null
        })
        this.status('call_stop')
    }
}
