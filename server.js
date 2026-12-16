import express from 'express'
import http from 'http'
import {WebSocketServer} from 'ws'
import logger from './logger.js'

const app = express()
app.use(express.static('app'))
const server = http.createServer(app)

const wss = new WebSocketServer({server})
const connections = []

const sendTo = (name, payload) => {
    connections.forEach(client => {
        if (client.name !== name || client.readyState !== 1) return
        try {
            client.send(JSON.stringify(payload))
        } catch (error) {
            logger.error('SEND to ' + name + ' failed: ' + (error?.message || String(error)))
        }
    })
}

wss.on('connection', (conn, request) => {
    const name = new URLSearchParams(request.url.split('?')[1] ?? '').get('name')
    if (!name) return conn.close()

    for (let i = connections.length - 1; i >= 0; i--) {
        if (connections[i].name === name) {
            try {
                connections[i].close()
            } catch (_) {
            }
            connections.splice(i, 1)
        }
    }

    connections.push(conn)
    conn.name = name
    logger.log('CONNECTED ' + name)

    conn.on('message', (message) => {
        let data
        try {
            data = JSON.parse(message)
        } catch (error) {
            logger.error('INVALID MESSAGE from ' + name + ': ' + (error?.message || String(error)))
            return
        }

        if (!data.to) return

        sendTo(data.to, {from: conn.name, to: data.to, type: data.type, message: data.message})
    })

    conn.on('close', () => {
        const idx = connections.indexOf(conn)
        if (idx !== -1) {
            connections.splice(idx, 1)
        }
    })
})

logger.init(wss)
const PORT = process.env.PORT ?? 801
server.listen(PORT, () => {
    console.log('HTTP + WebSocket listening on port ' + PORT)
    logger.log('START on port ' + PORT)
})
