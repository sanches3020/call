import express from 'express'
import fs from 'fs'
import http from 'http'
import {WebSocketServer} from 'ws'
import logger from './logger.js'

const app = express()
app.use(express.static('app'))
const server = http.createServer(app)

const wss = new WebSocketServer({server})
const connections = []
const rooms = {}
var users = []
var history = []

if (fs.existsSync("history.jsonl")) {
    history = fs.readFileSync("history.jsonl", {encoding: 'utf8'}).split("\n").filter(Boolean)
}
for (var line of history) {
    users.push(JSON.parse(line))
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

        if (data.type === "user_info") {
            fs.appendFileSync("history.jsonl", JSON.stringify(data) + "\n")
            return
        }

        if (data.type === 'room_join' && data.room) {
            const room = String(data.room)
            if (!rooms[room]) {
                rooms[room] = []
            }
            if (!rooms[room].includes(conn.name)) {
                rooms[room].push(conn.name)
            }

            const others = rooms[room].filter(n => n !== conn.name)
            if (others.length > 0) {
                const target = others[others.length - 1]
                if (conn.readyState === 1) {
                    conn.send(JSON.stringify({type: 'auto_connect', target, room}))
                }
            }
            return
        }

        if (data.type === 'room_message' && data.room) {
            const room = String(data.room)
            const members = rooms[room] || []
            connections.forEach(client => {
                if (client.readyState === 1 && client.name !== conn.name && members.includes(client.name)) {
                    client.send(JSON.stringify({
                        from: conn.name,
                        room,
                        type: data.messageType || 'text',
                        message: data.message
                    }))
                }
            })
            return
        }

        connections.forEach(client => {
            if (client.name === data.to && client.readyState === 1) {
                client.send(JSON.stringify({from: conn.name, type: data.type, message: data.message}))
            }
        })
    })

    conn.on('close', () => {
        const idx = connections.indexOf(conn)
        if (idx !== -1) {
            connections.splice(idx, 1)
        }
        Object.keys(rooms).forEach(roomKey => {
            rooms[roomKey] = rooms[roomKey].filter(n => n !== conn.name)
            if (rooms[roomKey].length === 0) {
                delete rooms[roomKey]
            }
        })
    })
})

logger.init(wss)
const PORT = process.env.PORT ?? 801
server.listen(PORT, () => {
    console.log('HTTP + WebSocket listening on port ' + PORT)
    logger.log('START on port ' + PORT)
})