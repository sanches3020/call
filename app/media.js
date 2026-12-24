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

class Media {
    connection = null
    soundStream = null
    cameraSender = null
    theirScreen = null
    theirCameraId = null
    theirStream = null
    muted = false
    isTalking = false
    talkTimer = null
    sharingMyScreen = false

    constructor(options) {
        this.connection = options.connection
        this.videoId = options.videoId
        this.send = options.send
        this.status = options.status
        this.sendNewOffer = options.sendNewOffer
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

    stop() {
        this.soundStream?.getTracks().forEach(track => track.stop())
        const el = document.getElementById(this.videoId)
        if (el) {
            el.pause()
            el.srcObject = null
        }
        clearTimeout(this.talkTimer)
        this.connection = null
        this.soundStream = null
        this.cameraSender = null
        this.theirStream = null
        this.theirScreen = null
        this.theirCameraId = null
        this.sharingMyScreen = false
        this.talkTimer = null
    }
}
