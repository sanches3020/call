import express from 'express'
import fs from 'fs'
import http from 'http'

const app = express()
app.use(express.static('.'))
const server = http.createServer(app)
import {WebSocketServer} from 'ws'

const wss = new WebSocketServer({server})
const connections = []
const rooms = {}
var users = []
var history = []
if (fs.existsSync("history.jsonl"))
    history = fs.readFileSync("history.jsonl", {encoding: 'utf8'}).split("\n").filter(Boolean)
for (var line of history) {
    users.push(JSON.parse(line))
}
wss.on('connection', (conn, request) => {
    const name = new URLSearchParams(request.url.split('?')[1] ?? '').get('name')
    if (!name || connections.some(s => s.name === name)) return conn.close()
    connections.push(conn)
    conn.name = name
    conn.on('message', (message) => {
        const data = JSON.parse(message)
        if (data.type === "user_info") {
            fs.appendFileSync("history.jsonl", JSON.stringify(data) + "\n")
        }
        if (data.type === 'room_join' && data.room) {
            if (!rooms[data.room]) {
                rooms[data.room] = []
            }
            if (!rooms[data.room].includes(conn.name)) {
                rooms[data.room].push(conn.name)
            }
            if (rooms[data.room].length === 2) {
                const [userA, userB] = rooms[data.room]
                connections.forEach(client => {
                    if (client.readyState === 1 && (client.name === userA || client.name === userB)) {
                        const target = client.name === userA ? userB : userA
                        client.send(JSON.stringify({type: 'auto_connect', target, room: data.room}))
                    }
                })
            }
            return
        }
        if (data.type === 'room_message' && data.room) {
            const members = rooms[data.room] || []
            connections.forEach(client => {
                if (client.readyState === 1 && client.name !== conn.name && members.includes(client.name)) {
                    client.send(JSON.stringify({
                        from: conn.name,
                        room: data.room,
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
        connections.splice(connections.indexOf(conn), 1)
        Object.keys(rooms).forEach(roomKey => {
            rooms[roomKey] = rooms[roomKey].filter(n => n !== conn.name)
            if (rooms[roomKey].length === 0) {
                delete rooms[roomKey]
            }
        })
    })
})
import logger from './logger.js'

logger.init(wss)
const PORT = process.env.PORT ?? 801
server.listen(PORT, () => {
    console.log('HTTP + WebSocket listening on port ' + PORT)
    logger.log('START on port ' + PORT)
})