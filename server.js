import express from 'express'
import http from 'http'
import {WebSocketServer} from 'ws'
import logger from './logger.js'

const app = express()
app.use(express.static('app'))
const server = http.createServer(app)

const wss = new WebSocketServer({server})
const connections = []
const rooms = {}

const leaveRoom = (room, name) => {
    if (!rooms[room]?.includes(name)) return
    rooms[room] = rooms[room].filter(n => n !== name)
    rooms[room].forEach(n => {
        const client = connections.find(c => c.name === n && c.readyState === 1)
        client?.send(JSON.stringify({from: name, to: room, type: 'room_leave', message: name}))
    })
    if (rooms[room].length === 0) delete rooms[room]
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

    conn.on('message', (message) => {
        let data
        try {
            data = JSON.parse(message)
        } catch {
            return
        }

        if (data.type === 'room_join' && data.to) {
            const room = String(data.to)
            if (!rooms[room]) {
                rooms[room] = []
            }
            if (!rooms[room].includes(conn.name)) {
                rooms[room].push(conn.name)
            }

            conn.send(JSON.stringify({from: room, to: conn.name, type: 'room_peers', message: rooms[room].slice()}))

            rooms[room].forEach(name => {
                if (name === conn.name) return
                const client = connections.find(c => c.name === name && c.readyState === 1)
                client?.send(JSON.stringify({from: conn.name, to: name, type: 'room_join', message: room}))
            })
            return
        }

        if (data.type === 'room_message' && data.to) {
            const room = String(data.to)
            const members = rooms[room] || []
            connections.forEach(client => {
                if (client.readyState === 1 && client.name !== conn.name && members.includes(client.name)) {
                    client.send(JSON.stringify({
                        from: conn.name,
                        to: room,
                        type: data.messageType || 'text',
                        message: data.message
                    }))
                }
            })
            return
        }

        if (data.type === 'room_leave' && data.to) {
            leaveRoom(String(data.to), conn.name)
            return
        }

        connections.forEach(client => {
            if (client.name === data.to && client.readyState === 1) {
                client.send(JSON.stringify({from: conn.name, to: data.to, type: data.type, message: data.message}))
            }
        })
    })

    conn.on('close', () => {
        const idx = connections.indexOf(conn)
        if (idx !== -1) {
            connections.splice(idx, 1)
        }
        if (connections.some(c => c.name === conn.name)) return
        Object.keys(rooms).forEach(roomKey => leaveRoom(roomKey, conn.name))
    })
})

logger.init(wss)
const PORT = process.env.PORT ?? 801
server.listen(PORT, () => {
    console.log('HTTP + WebSocket listening on port ' + PORT)
    logger.log('START on port ' + PORT)
})