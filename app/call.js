const OFFER_SETTINGS = {
    offerToReceiveAudio: true,
    offerToReceiveVideo: true
}

class Call {
    settings = {
        iceServers: [
            {urls: 'stun:stun.l.google.com:19302'},
            {urls: 'turn:77.37.49.7:3478', username: 'user', credential: 'pass'}
        ]
    }
    connection = null
    needNewOffer = false
    needRestart = false
    time = 0
    timeTimer = null
    myAddresses = []
    theirAddresses = []
    sendingOffer = false
    skipOffer = false
    closed = false
    savedOffer = null
    accepted = false
    nextTask = Promise.resolve()

    constructor(send, status, videoId, options = {}) {
        this.send = send
        this.status = status || (() => {})
        this.goSecond = !!options.goSecond
        this.log = options.log || (() => {})
        this.connection = new RTCPeerConnection(this.settings)
        this.media = new Media({
            connection: this.connection,
            videoId: videoId,
            send: send,
            status: this.status,
            sendNewOffer: () => this.addTask(() => this.sendNewOfferNow())
        })
        this.retry = new Retry({
            getConnection: () => this.connection,
            isClosed: () => this.closed,
            sendNewOffer: restart => this.addTask(() => this.sendNewOfferNow(restart)),
            stopCall: () => this.stopCall(),
            status: this.status,
            log: this.log
        })
        this.connection.onconnectionstatechange = () => {
            const state = this.connection?.connectionState || 'closed'
            this.log('connection state: ' + state)
            if (state === 'connected') {
                this.retry.reset()
                if (!this.timeTimer) {
                    this.timeTimer = setInterval(() => {
                        this.time++
                        const minutes = String(Math.floor(this.time / 60)).padStart(2, '0')
                        const seconds = String(this.time % 60).padStart(2, '0')
                        this.status('call_duration', minutes + ':' + seconds)
                    }, 1000)
                }
                this.status('call_connected', 'Подключено')
            } else if (state === 'disconnected' || state === 'failed') {
                this.retry.tryLater(state === 'failed' ? 0 : 3000)
            }
        }
        this.connection.onicecandidate = event => {
            if (!event || !event.candidate) return
            if (this.connection?.remoteDescription) this.send('call_candidate', event.candidate)
            else this.myAddresses.push(event.candidate)
        }
        this.connection.oniceconnectionstatechange = () => {
            const state = this.connection?.iceConnectionState || 'closed'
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
            await this.media.addMyTracks()
            const offer = await this.connection.createOffer(OFFER_SETTINGS)
            await this.connection.setLocalDescription(offer)
            this.status('call_start', 'Ждём ответа...')
            this.send('call_start', this.connection.localDescription)
        })
    }

    async readMessage(data) {
        if (data.type === 'call_stop') return this.stopCall()
        if (data.type === 'video_stop') {
            this.media.theirScreen = null
            return this.status('video_stop')
        }
        if (data.type === 'camera_state') {
            this.media.theirCameraId = data.message?.on ? data.message.streamId : null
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
                await this.answer(data.message, data.type === 'call_start')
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
        if (this.needNewOffer && !this.closed && connection.signalingState === 'stable') {
            this.needNewOffer = false
            const restart = this.needRestart
            this.needRestart = false
            await this.sendNewOfferNow(restart)
        }
    }

    async answer(offer, addTracks) {
        const connection = this.connection
        await connection.setRemoteDescription(offer)
        if (addTracks) await this.media.addMyTracks()
        await connection.setLocalDescription(await connection.createAnswer())
        this.status('call_connecting', 'Подключение...')
        this.send('call_answer', connection.localDescription)
        await this.sendAddresses()
    }

    answerCall() {
        return this.addTask(async () => {
            const offer = this.savedOffer
            if (!offer) return
            this.savedOffer = null
            this.accepted = true
            await this.answer(offer, true)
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

    async sendNewOfferNow(restart = false) {
        if (this.closed || !this.connection) return
        if (this.sendingOffer || this.connection.signalingState !== 'stable') {
            this.needNewOffer = true
            this.needRestart = this.needRestart || restart
            return
        }
        this.sendingOffer = true
        try {
            const offer = await this.connection.createOffer({...OFFER_SETTINGS, iceRestart: !!restart})
            await this.connection.setLocalDescription(offer)
            this.send('call_offer', this.connection.localDescription)
        } finally {
            this.sendingOffer = false
        }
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
