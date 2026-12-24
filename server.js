import express from 'express'
import http from 'http'
import {WebSocketServer} from 'ws'
import logger from './logger.js'

const app = express()
app.use(express.static('app'))
const server = http.createServer(app)

const wss = new WebSocketServer({server})
const connections = new Map()

const sendTo = (name, payload) => {
    const client = connections.get(name)
    if (client?.readyState === 1) client.send(JSON.stringify(payload))
}

wss.on('connection', (conn, request) => {
    const name = new URLSearchParams(request.url.split('?')[1] ?? '').get('name')
    if (!name) return conn.close()
    connections.get(name)?.close()
    connections.set(name, conn)
    conn.name = name
    logger.log('CONNECTED ' + name)

    conn.on('message', (message) => {
        const data = JSON.parse(message)
        sendTo(data.to, {from: name, to: data.to, type: data.type, message: data.message})
    })

    conn.on('close', () => connections.get(name) === conn && connections.delete(name))
})

logger.init(wss)
const PORT = process.env.PORT ?? 801
server.listen(PORT, () => {
    console.log('HTTP + WebSocket listening on port ' + PORT)
    logger.log('START on port ' + PORT)
})
