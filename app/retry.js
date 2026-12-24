const MAX_TRIES = 5

class Retry {
    tries = 0
    timer = null

    constructor(options) {
        this.getConnection = options.getConnection
        this.isClosed = options.isClosed
        this.sendNewOffer = options.sendNewOffer
        this.stopCall = options.stopCall
        this.status = options.status
        this.log = options.log
    }

    reset() {
        this.tries = 0
        if (this.timer) {
            clearTimeout(this.timer)
            this.timer = null
        }
    }

    tryLater(delay) {
        const connection = this.getConnection()
        if (this.isClosed() || !connection || this.timer) return
        if (this.tries >= MAX_TRIES) {
            this.log('stopped trying after ' + this.tries + ' tries')
            this.stopCall()
            return
        }
        const wait = delay || Math.min(8000, 1000 * Math.pow(2, this.tries))
        this.log('try again in ' + wait + 'ms')
        this.timer = setTimeout(() => {
            this.timer = null
            this.tryAgain()
        }, wait)
    }

    async tryAgain() {
        const connection = this.getConnection()
        if (this.isClosed() || !connection) return
        this.tries++
        this.log('restart try ' + this.tries)
        this.status('reconnecting', 'Восстановление соединения...')
        try {
            connection.restartIce()
        } catch (error) {
            this.log('start again failed: ' + ((error && error.message) || error))
        }
        await this.sendNewOffer(true)
        const next = this.getConnection()
        if (!next) return
        if (next.connectionState === 'connected') {
            this.reset()
            return
        }
        if (!this.timer) this.tryLater()
    }

    resume() {
        this.reset()
        if (this.isClosed() || !this.getConnection()) return
        this.tryAgain()
    }
}
