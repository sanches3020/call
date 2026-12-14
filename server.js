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
const leaveTimers = new Map()
const LEAVE_GRACE_MS = 15000
var users = []
var history = []

if (fs.existsSync("history.jsonl")) {
    history = fs.readFileSync("history.jsonl", {encoding: 'utf8'}).split("\n").filter(Boolean)
}
for (var line of history) {
    try {
        users.push(JSON.parse(line))
    } catch (error) {
        logger.error('HISTORY READ failed: ' + (error?.message || String(error)))
    }
}

const isOnline = (name) => connections.some(c => c.name === name && c.readyState === 1)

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

const leaveRoom = (room, name) => {
    const members = rooms[room]
    if (!members || !members.includes(name)) return
    rooms[room] = members.filter(n => n !== name)
    rooms[room].forEach(n => sendTo(n, {from: name, to: room, type: 'room_leave', message: name}))
    if (rooms[room].length === 0) delete rooms[room]
}

const clearLeaveTimer = (name) => {
    const timer = leaveTimers.get(name)
    if (timer) {
        clearTimeout(timer)
        leaveTimers.delete(name)
    }
}

const scheduleLeave = (name) => {
    clearLeaveTimer(name)
    const timer = setTimeout(() => {
        leaveTimers.delete(name)
        if (isOnline(name)) return
        Object.keys(rooms).forEach(room => leaveRoom(room, name))
        logger.log('REMOVED inactive user ' + name)
    }, LEAVE_GRACE_MS)
    leaveTimers.set(name, timer)
}

wss.on('connection', (conn, request) => {
    const name = new URLSearchParams(request.url.split('?')[1] ?? '').get('name')
    if (!name) return conn.close()

    clearLeaveTimer(name)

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

        if (data.type === "user_info") {
            try {
                fs.appendFileSync("history.jsonl", JSON.stringify(data) + "\n")
            } catch (error) {
                logger.error('HISTORY WRITE failed: ' + (error?.message || String(error)))
            }
            return
        }

        if (data.type === 'client_error') {
            const detail = typeof data.message === 'object' ? JSON.stringify(data.message) : String(data.message)
            logger.error('CLIENT ERROR [' + name + '] ' + detail)
            return
        }

        const room = data.room ?? data.to

        if (data.type === 'room_join' && room) {
            const roomId = String(room)
            if (!rooms[roomId]) {
                rooms[roomId] = []
            }
            if (!rooms[roomId].includes(conn.name)) {
                rooms[roomId].push(conn.name)
            }

            const members = rooms[roomId].slice()
            if (conn.readyState === 1) {
                conn.send(JSON.stringify({
                    from: roomId,
                    to: conn.name,
                    type: 'room_peers',
                    room: roomId,
                    message: members,
                    online: members.filter(isOnline)
                }))
            }
            members.forEach(member => {
                if (member !== conn.name) {
                    sendTo(member, {from: conn.name, to: roomId, type: 'room_join', message: roomId})
                }
            })
            return
        }

        if (data.type === 'room_leave' && room) {
            leaveRoom(String(room), conn.name)
            return
        }

        if (data.type === 'room_message' && room) {
            const roomId = String(room)
            const members = rooms[roomId] || []
            connections.forEach(client => {
                if (client.readyState === 1 && client.name !== conn.name && members.includes(client.name)) {
                    client.send(JSON.stringify({
                        from: conn.name,
                        room: roomId,
                        type: data.messageType || 'text',
                        message: data.message
                    }))
                }
            })
            return
        }

        if (!data.to) return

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
        if (isOnline(conn.name)) return
        scheduleLeave(conn.name)
    })
})

logger.init(wss)
const PORT = process.env.PORT ?? 801
server.listen(PORT, () => {
    console.log('HTTP + WebSocket listening on port ' + PORT)
    logger.log('START on port ' + PORT)
})
