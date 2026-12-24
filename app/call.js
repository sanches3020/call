const CALL_SETTINGS = {
    iceServers: [
        {urls: 'stun:stun.l.google.com:19302'},
        {urls: 'turn:77.37.49.7:3478', username: 'user', credential: 'pass'}
    ]
}

class Call {
    connection = null
    needNewOffer = false
    needRestart = false
    time = 0
    timeTimer = null
    myAddresses = []
    theirAddresses = []
    goSecond = false
    sendingOffer = false
    skipOffer = false
    closed = false
    savedOffer = null
    accepted = false
    nextTask = Promise.resolve()
    log = () => {}

    constructor(send, status, videoId, options = {}) {
        this.send = send
        this.status = status || (() => {})
        this.goSecond = !!options.goSecond
        this.log = options.log || (() => {})
        this.connection = new RTCPeerConnection(CALL_SETTINGS)
        this.media = new Media({
            connection: this.connection,
            videoId: videoId,
            send: send,
            status: this.status,
            sendNewOffer: () => this.sendNewOffer()
        })
        this.retry = new Retry({
            getConnection: () => this.connection,
            isClosed: () => this.closed,
            sendNewOffer: restart => this.sendNewOffer(restart),
            stopCall: () => this.stopCall(),
            status: this.status,
            log: this.log
        })
        this.connection.onconnectionstatechange = () => {
            const state = this.connection ? this.connection.connectionState : 'closed'
            this.log('connection state: ' + state)
            if (state === 'connected') {
                this.retry.reset()
                this.onConnected()
            } else if (state === 'disconnected') {
                this.retry.tryLater(3000)
            } else if (state === 'failed') {
                this.retry.tryLater(0)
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
        this.connection.ontrack = event => this.media.playStream(event)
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
                await this.media.addMyTracks()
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
            this.media.theirScreen = null
            this.status('video_stop')
            return
        }
        if (data.type === 'camera_state') {
            this.media.theirCameraId = data.message && data.message.on ? data.message.streamId : null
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
                if (data.type === 'call_start') await this.media.addMyTracks()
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
                await this.media.addMyTracks()
                await connection.setLocalDescription(await connection.createAnswer())
                this.send('call_answer', connection.localDescription)
                await this.sendAddresses()
            } catch (error) {
                this.showError('answer', error)
            }
        })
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

    endCall() {
        this.stopCall()
        this.send('call_stop')
    }

    stopCall() {
        if (this.closed) return
        this.closed = true
        this.retry.reset()
        this.needNewOffer = false
        this.needRestart = false
        this.media.stop()
        this.connection?.close()
        clearInterval(this.timeTimer)
        this.connection = null
        this.time = 0
        this.myAddresses = []
        this.theirAddresses = []
        this.timeTimer = null
        this.status('call_stop')
    }
}
