app.controller('call', function ($scope, $timeout, socket) {
    const NAME_STORAGE_KEY = 'call_username'
    const params = new URLSearchParams(location.search)
    const generateName = () => `user_${Math.random().toString(36).slice(2, 7)}`
    const userName = (params.get('name') || sessionStorage.getItem(NAME_STORAGE_KEY) || generateName()).trim()
    sessionStorage.setItem(NAME_STORAGE_KEY, userName)
    const hashQuery = location.hash.split('?')[1] || ''
    let roomId = hashQuery && !hashQuery.includes('=') ? decodeURIComponent(hashQuery) : null

    const writeRoomUrl = (room) => {
        const base = location.hash.split('?')[0] || '#/call'
        history.replaceState(null, '', location.pathname + location.search + base + (room ? '?' + encodeURIComponent(room) : ''))
    }

    $scope.logs = []
    $scope.logsOpen = false
    $scope.logsUnread = 0
    $scope.inCall = false
    $scope.showVideo = false
    $scope.sharing = false
    $scope.muted = false
    $scope.selfVideoOn = false
    $scope.stageStatus = 'Ожидание подключения или демонстрации экрана'
    $scope.peers = []

    const calls = {}
    const peerState = {}
    let members = []
    let stageOwner = null
    let pinned = null

    const sound_call = new Audio('/sounds/call.mp3')
    sound_call.loop = true

    const playSound = (file) => {
        const audio = new Audio('/sounds/' + file)
        audio.play().catch(() => {
        })
    }

    const hiddenEvents = new Set([
        'text', 'room_message', 'call_candidate', 'call_start', 'call_offer',
        'call_answer', 'call_stop', 'call_connecting', 'call_connected',
        'call_duration', 'room_join', 'room_peers', 'room_leave',
        'video_stop', 'camera_state', 'audio_state'
    ])
    const hiddenPrefixes = ['WS <-', 'WS ->']

    const log = (...args) => {
        const text = args.join(' ')
        if (hiddenPrefixes.some(p => text.startsWith(p))) return
        $scope.$applyAsync(() => {
            $scope.logs.push(text)
            if ($scope.logs.length > 500) $scope.logs.splice(0, $scope.logs.length - 500)
            if (!$scope.logsOpen && text.startsWith('ERROR')) $scope.logsUnread++
        })
        $timeout(() => {
            const sysLog = document.getElementById('sys-log')
            if (sysLog) sysLog.scrollTop = sysLog.scrollHeight
        })
    }

    $scope.toggleLogs = () => {
        $scope.logsOpen = !$scope.logsOpen
        if (!$scope.logsOpen) return
        $scope.logsUnread = 0
        $timeout(() => {
            const sysLog = document.getElementById('sys-log')
            if (sysLog) sysLog.scrollTop = sysLog.scrollHeight
        })
    }

    $scope.clearLogs = () => {
        $scope.logs = []
        $scope.logsUnread = 0
    }

    const reportError = (context, detail) => {
        const message = String((detail && (detail.stack || detail.message || detail.name)) || detail || 'Неизвестная ошибка')
        log('ERROR', context + ':', message)
        socket.send({
            type: 'client_error',
            level: 'error',
            message: {context, message, room: roomId, user: userName}
        })
    }

    const onWindowError = (event) => reportError('window', event.error || event.message)
    const onUnhandledRejection = (event) => reportError('promise', event.reason)
    window.addEventListener('error', onWindowError)
    window.addEventListener('unhandledrejection', onUnhandledRejection)
    $scope.$on('$destroy', () => {
        window.removeEventListener('error', onWindowError)
        window.removeEventListener('unhandledrejection', onUnhandledRejection)
    })

    const getPeerState = (name) => peerState[name] || (peerState[name] = {videoOn: false, muted: false, speaking: false})

    const syncPeers = () => {
        const list = [{name: userName, self: true, videoOn: $scope.selfVideoOn, muted: $scope.muted, speaking: false}]
        members.filter(n => n !== userName).forEach(n => list.push({name: n, self: false, ...getPeerState(n)}))
        $scope.peers = list
    }

    const setStage = (owner, stream) => {
        if (!stream) return
        stageOwner = owner
        const el = document.getElementById('video1')
        if (!el) return
        if (el.srcObject !== stream) el.srcObject = stream
        const call = calls[owner]
        el.muted = !(call && call.remoteScreenStream === stream)
        el.play().catch(() => {
        })
        $scope.showVideo = true
        if (owner === 'self') {
            $scope.stageStatus = stream === localScreenStream ? 'Вы демонстрируете свой экран' : 'Ваше видео'
        } else if (call && call.remoteScreenStream === stream) {
            $scope.stageStatus = 'Демонстрация экрана — ' + owner
        } else {
            $scope.stageStatus = 'Видео — ' + owner
        }
    }

    const clearStage = () => {
        stageOwner = null
        const el = document.getElementById('video1')
        if (el) {
            el.pause()
            el.srcObject = null
        }
        $scope.showVideo = false
        $scope.stageStatus = Object.keys(calls).length ? 'В звонке' : 'Ожидание подключения или демонстрации экрана'
    }

    const updateStage = () => {
        if (pinned) {
            const call = calls[pinned]
            const stream = pinned === 'self'
                ? ($scope.sharing ? localScreenStream : ($scope.selfVideoOn ? localCameraStream : null))
                : (call && (call.remoteScreenStream || (getPeerState(pinned).videoOn ? call.peerStream : null)))
            if (stream) {
                setStage(pinned, stream)
                return
            }
        }
        if ($scope.sharing && localScreenStream) {
            setStage('self', localScreenStream)
            return
        }
        const next = Object.keys(calls).find(n => calls[n].remoteScreenStream)
        if (next) {
            setStage(next, calls[next].remoteScreenStream)
            return
        }
        clearStage()
    }

    const removePeer = (name) => {
        const call = calls[name]
        delete calls[name]
        delete peerState[name]
        members = members.filter(n => n !== name)
        if (pinned === name) pinned = null
        if (stageOwner === name) updateStage()
        syncPeers()
        if (call && call.peer) {
            call.callStop()
            call.send('call_stop')
        }
    }

    $scope.selectPeer = (name) => {
        pinned = pinned === name ? null : name
        updateStage()
    }

    const onCallState = (name, state, detail) => $scope.$applyAsync(() => {
        if (state === 'call_start') {
            $scope.stageStatus = detail || 'Вызов...'
        } else if (state === 'call_connecting') {
            sound_call.pause()
            $scope.stageStatus = detail || 'Соединение...'
        } else if (state === 'reconnecting') {
            $scope.stageStatus = detail || 'Восстановление соединения...'
        } else if (state === 'call_connected') {
            sound_call.pause()
            if (!stageOwner) $scope.stageStatus = 'В звонке'
        } else if (state === 'video_start') {
            $scope.sharing = true
            updateStage()
        } else if (state === 'video_play') {
            updateStage()
        } else if (state === 'video_stop') {
            updateStage()
        } else if (state === 'audio_start') {
            getPeerState(name).speaking = true
            syncPeers()
        } else if (state === 'audio_stop') {
            getPeerState(name).speaking = false
            syncPeers()
        } else if (state === 'camera_error' || state === 'share_error' || state === 'error') {
            reportError(name, detail)
        } else if (state === 'call_stop') {
            removePeer(name)
        }
    })

    const createCall = (name, initiator) => {
        if (calls[name]) return calls[name]
        const call = new Call(
            (type, message) => {
                socket.send({to: name, type, message})
                if (!hiddenEvents.has(type)) log('WS ->', type)
            },
            (state, detail) => onCallState(name, state, detail),
            'peer-video-' + name,
            {
                polite: userName > name,
                log: (message) => log('RTC [' + name + ']:', message)
            }
        )
        calls[name] = call
        const state = getPeerState(name)
        call.remoteCameraStreamId = state.videoOn ? state.streamId : null
        call.setMuted($scope.muted)
        syncPeers()
        if (initiator) call.callStart()
        return call
    }

    $scope.toggleMute = () => {
        if (!$scope.inCall) return
        $scope.muted = !$scope.muted
        playSound($scope.muted ? 'mute.mp3' : 'unmute.mp3')
        Object.values(calls).forEach(c => c.setMuted($scope.muted))
        syncPeers()
    }

    $scope.toggleVideo = () => {
        if (!$scope.inCall) return
        if ($scope.selfVideoOn) {
            $scope.selfVideoOn = false
            Object.values(calls).forEach(c => c.disableCamera())
            stopLocalCamera()
            syncPeers()
            updateStage()
            return
        }
        getLocalCamera().then(stream => $scope.$applyAsync(() => {
            $scope.selfVideoOn = true
            const el = document.getElementById('local-camera')
            if (el) {
                el.muted = true
                el.srcObject = stream
                el.play().catch(() => {
                })
            }
            Object.values(calls).forEach(c => c.enableCamera())
            syncPeers()
            updateStage()
        })).catch(e => $scope.$applyAsync(() => log('CAMERA ERROR:', e.name, e.message)))
    }

    const stopShare = () => {
        $scope.sharing = false
        Object.values(calls).forEach(c => c.stopScreenShare())
        stopLocalScreen()
        playSound('share_screen_off.mp3')
        updateStage()
    }

    $scope.toggleShare = () => {
        if (!$scope.inCall) return
        if ($scope.sharing) {
            stopShare()
            return
        }
        navigator.mediaDevices.getDisplayMedia({video: true, audio: false}).then(stream => {
            localScreenStream = stream
            stream.getVideoTracks()[0].onended = () => $scope.$applyAsync(stopShare)
            $scope.$applyAsync(() => {
                $scope.sharing = true
                playSound('share_screen.mp3')
                updateStage()
                Object.values(calls).forEach(c => c.shareScreen())
            })
        }).catch(e => $scope.$applyAsync(() => log('SCREEN ERROR:', e.name, e.message)))
    }

    $scope.leaveRoom = () => {
        Object.values(calls).forEach(c => c.hangup())
        Object.keys(calls).forEach(k => delete calls[k])
        Object.keys(peerState).forEach(k => delete peerState[k])
        members = []
        stopLocalCamera()
        stopLocalScreen()
        pinned = null
        clearStage()
        sound_call.pause()
        $scope.inCall = false
        $scope.sharing = false
        $scope.selfVideoOn = false
        $scope.muted = false
        $scope.stageStatus = 'Ожидание подключения или демонстрации экрана'
        if (roomId) socket.send({to: roomId, type: 'room_leave', message: null})
        roomId = null
        writeRoomUrl(null)
        syncPeers()
    }

    $scope.toggleFullscreen = () => {
        if ($scope.sharing || !$scope.showVideo) return
        const videoEl = document.getElementById('video1')
        if (document.fullscreenElement) {
            document.exitFullscreen()
        } else {
            videoEl?.requestFullscreen().catch(() => {})
        }
    }

    const socketUrl = `${location.protocol === 'https:' ? 'wss://' : 'ws://'}${location.host}?name=${encodeURIComponent(userName)}`

    log('CONNECTING:', socketUrl)

    socket.on('open', () => {
        log('CONNECTED')
        if (!roomId) {
            roomId = Math.random().toString(36).slice(2, 10)
            writeRoomUrl(roomId)
        }
        socket.send({to: roomId, type: 'room_join', message: null})
        Object.values(calls).forEach(call => call.resume())
    })

    socket.on('reconnecting', (info) => {
        log('RECONNECT:', 'попытка ' + info.attempt + ', через ' + Math.round(info.delay / 1000) + 'с')
    })

    socket.on('message', (data) => {
        if (typeof data !== 'object' || data === null) {
            log(data)
            return
        }
        if (!hiddenEvents.has(data.type)) log('WS <-', data.type)

        if (data.type === 'room_peers') {
            members = Array.isArray(data.message) ? data.message.slice() : []
            const online = Array.isArray(data.online) ? data.online : members
            Object.keys(calls).forEach(n => {
                if (!members.includes(n)) removePeer(n)
            })
            $scope.inCall = true
            online.filter(n => n !== userName).forEach(n => createCall(n, true))
            syncPeers()
        } else if (data.type === 'room_join' && data.from) {
            const known = members.includes(data.from) || !!calls[data.from]
            if (!members.includes(data.from)) members.push(data.from)
            if (!known) playSound('join.mp3')
            $scope.inCall = true
            createCall(data.from, false)
            syncPeers()
        } else if (data.type === 'room_leave' && data.from) {
            playSound('leave.mp3')
            removePeer(data.from)
        } else if (data.from && ['call_start', 'call_answer', 'call_offer', 'call_candidate', 'call_stop', 'video_stop', 'camera_state', 'audio_state'].includes(data.type)) {
            if (data.type === 'call_start') sound_call.play()
            if (data.type === 'camera_state') {
                const state = getPeerState(data.from)
                state.videoOn = !!(data.message && data.message.on)
                state.streamId = data.message && data.message.streamId
                if (calls[data.from]) calls[data.from].remoteCameraStreamId = state.videoOn ? state.streamId : null
                syncPeers()
            } else if (data.type === 'audio_state') {
                getPeerState(data.from).muted = !!(data.message && data.message.muted)
                syncPeers()
            }
            const call = calls[data.from] || (['call_start', 'call_offer'].includes(data.type) ? createCall(data.from, false) : null)
            call?.messageReceive(data)
        }
    })

    socket.on('close', () => {
        log('CLOSED', 'переподключение...')
    })

    socket.on('error', (error) => {
        log('ERROR', 'WebSocket:', (error && (error.message || error.type)) || 'ошибка соединения')
        console.error(error)
    })

    socket.connect(socketUrl)
})
