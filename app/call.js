let localCameraStream = null
let localScreenStream = null

const getLocalCamera = async () => {
    if (!localCameraStream) {
        localCameraStream = await navigator.mediaDevices.getUserMedia({video: true, audio: false})
    }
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
    iceServers: [{
        urls: 'stun:stun.l.google.com:19302'
    }, {
        urls: 'turn:77.37.49.7:3478',
        username: 'user',
        credential: 'pass'
    }]
}

class Call {
    peer = null
    audioStream = null
    send = null
    status = null
    peerElementId = null
    cameraSender = null
    remoteScreenStream = null
    remoteCameraStreamId = null
    peerStream = null
    muted = false
    pendingRenegotiate = false
    isSpeaking = false
    speakTimeout = null
    duration = 0
    durationTimer = null
    localCandidates = []
    remoteCandidates = []
    isLocalScreenShare = false

    constructor(send, status, peerElementId) {
        this.send = send
        this.status = status || function () {
        }
        this.peerElementId = peerElementId
        this.peer = new RTCPeerConnection(RTC_CONFIG)
        this.peer.onconnectionstatechange = () => {
            if (this.peer.connectionState === 'connected') {
                this.callConnected()
            }
            if (this.peer.connectionState === 'disconnected' || this.peer.connectionState === 'failed') {
                this.callStop()
            }
        }
        this.peer.onicecandidate = event => {
            if (event && event.candidate) {
                if (this.peer.remoteDescription) {
                    this.send('call_candidate', event.candidate)
                } else {
                    this.localCandidates.push(event.candidate)
                }
            }
        }
        this.peer.ontrack = (event) => {
            this.streamPlay(event)
        }
    }

    async flushCandidates() {
        this.localCandidates.forEach(candidate => this.send('call_candidate', candidate))
        this.localCandidates = []
        for (const candidate of this.remoteCandidates) {
            try {
                await this.peer.addIceCandidate(candidate)
            } catch (_) {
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
            el.play().catch(() => {
            })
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

    async callStart() {
        try {
            await this.addLocalTracks()
            const offer = await this.peer.createOffer({offerToReceiveAudio: true, offerToReceiveVideo: true})
            await this.peer.setLocalDescription(offer)
            this.status('call_start', 'Ждём ответа...')
            this.send('call_start', this.peer.localDescription)
        } catch (error) {
            this.status('error', error.toString())
        }
    }

    async messageReceive(data) {
        if (data.type === 'call_start') {
            try {
                await this.peer.setRemoteDescription(data.message)
                await this.addLocalTracks()
                await this.peer.setLocalDescription(await this.peer.createAnswer())
                this.status('call_connecting', 'Подключение...')
                this.send('call_answer', this.peer.localDescription)
                await this.flushCandidates()
            } catch (err) {
                this.status('error', err.toString())
            }
        } else if (data.type === 'call_offer') {
            if (this.peer) {
                try {
                    await this.peer.setRemoteDescription(data.message)
                    await this.peer.setLocalDescription(await this.peer.createAnswer())
                    this.send('call_answer', this.peer.localDescription)
                    await this.flushCandidates()
                } catch (err) {
                    this.status('error', err.toString())
                }
            }
        } else if (data.type === 'call_answer') {
            if (this.peer && this.peer.signalingState === 'have-local-offer') {
                try {
                    this.status('call_connecting', 'Подключение...')
                    await this.peer.setRemoteDescription(data.message)
                    await this.flushCandidates()
                } catch (err) {
                    this.status('error', err.toString())
                }
            }
        } else if (data.type === 'call_candidate') {
            if (this.peer) {
                if (this.peer.remoteDescription) {
                    try {
                        await this.peer.addIceCandidate(data.message)
                    } catch (_) {
                    }
                } else {
                    this.remoteCandidates.push(data.message)
                }
            }
        } else if (data.type === 'call_stop') {
            this.callStop()
        } else if (data.type === 'video_stop') {
            this.remoteScreenStream = null
            this.status('video_stop')
        } else if (data.type === 'camera_state') {
            this.remoteCameraStreamId = data.message && data.message.on ? data.message.streamId : null
        }
        if (this.pendingRenegotiate && this.peer && this.peer.signalingState === 'stable') {
            this.pendingRenegotiate = false
            this.renegotiate()
        }
    }

    callConnected() {
        if (!this.durationTimer) {
            this.durationTimer = setInterval(() => {
                this.duration++
                let m = Math.floor(this.duration / 60).toString().padStart(2, '0')
                let s = (this.duration % 60).toString().padStart(2, '0')
                this.status('call_duration', m + ':' + s)
            }, 1000)
        }
        this.status('call_connected', 'Подключено')
    }

    toggleMute() {
        if (this.audioStream && this.audioStream.getAudioTracks()[0]) {
            let track = this.audioStream.getAudioTracks()[0]
            if (track.enabled) {
                track.enabled = false
                this.status('audio_mute')
            } else {
                track.enabled = true
                this.status('audio_unmute')
            }
        }
    }

    setMuted(muted) {
        this.muted = muted
        if (this.audioStream) {
            this.audioStream.getAudioTracks().forEach(track => track.enabled = !muted)
        }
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

    async renegotiate() {
        if (!this.peer) return
        if (this.peer.signalingState !== 'stable') {
            this.pendingRenegotiate = true
            return
        }
        const offer = await this.peer.createOffer({offerToReceiveAudio: true, offerToReceiveVideo: true})
        await this.peer.setLocalDescription(offer)
        this.send('call_offer', this.peer.localDescription)
    }

    cleanupLocalScreen({notifyRemote = false} = {}) {
        if (this.peer && this.isLocalScreenShare) {
            const sender = this.peer.getSenders().find(s => s.track && s.track.kind === 'video' && s !== this.cameraSender)
            if (sender) this.peer.removeTrack(sender)
            if (notifyRemote) {
                this.send('video_stop', {})
            }
            this.status('video_stop')
        }
        this.isLocalScreenShare = false
    }

    async shareScreen() {
        try {
            if (!this.peer || !localScreenStream) return
            const screenTrack = localScreenStream.getVideoTracks()[0]
            this.isLocalScreenShare = true
            const videoSender = this.peer.getSenders().find(s => s.track && s.track.kind === 'video' && s !== this.cameraSender)
            if (videoSender) {
                await videoSender.replaceTrack(screenTrack)
            } else {
                this.peer.addTrack(screenTrack, localScreenStream)
            }
            await this.renegotiate()
            this.status('video_start')
        } catch (error) {
            this.isLocalScreenShare = false
            this.status('share_error', error.toString())
        }
    }

    stopScreenShare() {
        if (this.isLocalScreenShare) {
            this.cleanupLocalScreen({notifyRemote: true})
        }
    }

    initAudioAnalyser(stream) {
        let ctx = new (window.AudioContext || window.webkitAudioContext)()
        let src = ctx.createMediaStreamSource(stream)
        let analyser = ctx.createAnalyser()
        analyser.fftSize = 512
        src.connect(analyser)
        let bufferLength = analyser.frequencyBinCount
        let dataArray = new Uint8Array(bufferLength)
        let checkVolume = () => {
            if (!this.peer) return
            analyser.getByteFrequencyData(dataArray)
            let total = dataArray.reduce((acc, val) => acc + val, 0)
            let average = total / bufferLength
            if (average > 25) {
                if (!this.isSpeaking) {
                    this.isSpeaking = true
                    this.status('audio_start')
                }
                if (this.speakTimeout) clearTimeout(this.speakTimeout)
                this.speakTimeout = setTimeout(() => {
                    this.isSpeaking = false
                    this.status('audio_stop')
                }, 1000)
            } else if (this.isSpeaking && !this.speakTimeout) {
                this.speakTimeout = setTimeout(() => {
                    this.isSpeaking = false
                    this.status('audio_stop')
                }, 1000)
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
        this.audioStream?.getTracks().forEach(track => track.stop())
        const el = document.getElementById(this.peerElementId)
        if (el) {
            el.pause()
            el.srcObject = null
        }
        this.peer?.close()
        this.peer = null
        this.audioStream = null
        this.cameraSender = null
        this.peerStream = null
        this.remoteScreenStream = null
        this.remoteCameraStreamId = null
        this.isLocalScreenShare = false
        this.pendingRenegotiate = false
        this.duration = 0
        this.localCandidates = []
        this.remoteCandidates = []
        if (this.speakTimeout) {
            clearTimeout(this.speakTimeout)
            this.speakTimeout = null
        }
        if (this.durationTimer) {
            clearInterval(this.durationTimer)
            this.durationTimer = null
        }
        this.status('call_stop')
    }
}