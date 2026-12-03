app.controller('call', function ($scope, $timeout, $location, socket) {
    const NAME_STORAGE_KEY = 'call_username'
    const params = new URLSearchParams(location.search)
    const hashParams = new URLSearchParams(location.hash.split('?')[1] || '')
    const generateName = () => `user_${Math.random().toString(36).slice(2, 7)}`
    const userName = (params.get('name') || sessionStorage.getItem(NAME_STORAGE_KEY) || generateName()).trim()
    sessionStorage.setItem(NAME_STORAGE_KEY, userName)
    let roomId = hashParams.get('room') || params.get('room')

    $scope.to = ''
    $scope.logs = []
    $scope.inCall = false
    $scope.showVideo = false
    $scope.stageStatus = 'Ожидание подключения или демонстрации экрана'
    $scope.peerName = 'Собеседник не выбран'
    $scope.peerAvatar = '?'

    let isSharingScreen = false
    let localStream = null
    let activeCall = null

    const sound_call = new Audio('/sounds/call.mp3')
    sound_call.loop = true

    const hiddenEvents = new Set([
        'text', 'room_message', 'call_candidate', 'call_start', 'call_offer',
        'call_answer', 'call_stop', 'call_connecting', 'call_connected',
        'call_duration', 'auto_connect', 'room_join', 'video_stop'
    ])
    const hiddenPrefixes = ['WS <-', 'WS ->', 'CONNECTING:', 'CONNECTED', 'CLOSED', 'ERROR']

    const log = (...args) => {
        const text = args.join(' ')
        if (hiddenPrefixes.some(p => text.startsWith(p))) return
        $scope.$applyAsync(() => $scope.logs.push(text))
        $timeout(() => {
            const sysLog = document.getElementById('sys-log')
            if (sysLog) sysLog.scrollTop = sysLog.scrollHeight
        })
    }

    const updatePeerCard = () => {
        const target = ($scope.to || '').trim()
        $scope.peerName = target || 'Собеседник не выбран'
        $scope.peerAvatar = target ? target.charAt(0).toUpperCase() : '?'
    }

    $scope.$watch('to', updatePeerCard)

    const showVideoStage = (show, statusText) => {
        if (statusText) $scope.stageStatus = statusText
        $scope.showVideo = show
    }

    const stopScreenUI = () => {
        isSharingScreen = false
        showVideoStage(false, activeCall ? 'В голосовом звонке' : 'Ожидание подключения или демонстрации экрана')
    }

    const finishCall = () => {
        localStream?.getTracks().forEach(t => t.stop())
        localStream = null
        sound_call.pause()
        const call = activeCall
        activeCall = null
        call?.hangup()
        isSharingScreen = false
        $scope.inCall = false
        showVideoStage(false, 'Ожидание подключения или демонстрации экрана')
    }

    const startCall = (acceptedIncoming) => {
        if (activeCall) return
        const to = acceptedIncoming ? acceptedIncoming.from : ($scope.to || '').trim()
        if (!to) return

        navigator.mediaDevices.getUserMedia({audio: true}).then(stream => {
            $scope.$applyAsync(() => {
                localStream = stream

                activeCall = new Call((type, message) => {
                    socket.send({to, type, message})
                    if (!hiddenEvents.has(type)) log('WS ->', type)
                }, (state, detail) => {
                    $scope.$applyAsync(() => {
                        if (state === 'call_start') {
                            sound_call.play()
                            $scope.stageStatus = detail || 'Вызов...'
                        } else if (state === 'call_connecting') {
                            sound_call.pause()
                            $scope.stageStatus = detail || 'Соединение...'
                        } else if (state === 'call_connected') {
                            sound_call.pause()
                            $scope.stageStatus = 'В голосовом звонке'
                        } else if (state === 'video_start') {
                            showVideoStage(false, 'Вы демонстрируете свой экран')
                        } else if (state === 'video_play') {
                            if (!isSharingScreen) showVideoStage(true, 'Демонстрация экрана')
                        } else if (state === 'video_stop') {
                            stopScreenUI()
                        } else if (state === 'call_stop' || state === 'error') {
                            finishCall()
                        }
                    })
                }, 'video1')

                $scope.inCall = true

                if (acceptedIncoming) {
                    sound_call.pause()
                    activeCall.messageReceive(acceptedIncoming)
                } else {
                    activeCall.callStart()
                }
            })
        }).catch(error => $scope.$applyAsync(() => {
            sound_call.pause()
            log('MIC ERROR:', error.name, error.message)
        }))
    }

    $scope.createRoom = () => {
        const room = `room_${Math.random().toString(36).slice(2, 10)}`
        roomId = room
        $location.search('room', room).replace()
        if (socket.isOpen()) socket.send({type: 'room_join', room})
    }

    $scope.shareScreen = () => {
        if (activeCall && !isSharingScreen) {
            isSharingScreen = true
            activeCall.shareScreen()
        }
    }

    $scope.toggleFullscreen = () => {
        if (isSharingScreen || !$scope.showVideo) return
        const videoEl = document.getElementById('video1')
        if (document.fullscreenElement) {
            document.exitFullscreen()
        } else {
            videoEl?.requestFullscreen().catch(() => {})
        }
    }

    $timeout(() => {
        const videoEl = document.getElementById('video1')
        videoEl?.addEventListener('loadedmetadata', () => {
            if (!isSharingScreen && videoEl.srcObject?.getVideoTracks().some(t => t.readyState === 'live')) {
                $scope.$applyAsync(() => showVideoStage(true))
            }
        })
    })

    const socketUrl = `${location.protocol === 'https:' ? 'wss://' : 'ws://'}${location.host}?name=${encodeURIComponent(userName)}`

    log('CONNECTING:', socketUrl)

    socket.on('open', () => {
        log('CONNECTED')
        if (roomId) socket.send({type: 'room_join', room: roomId})
    })

    socket.on('message', (data) => {
        if (typeof data !== 'object' || data === null) {
            log(data)
            return
        }
        if (!hiddenEvents.has(data.type)) log('WS <-', data.type)

        if (data.type === 'auto_connect' && data.target) {
            $scope.to = data.target
            startCall()
        } else if (data.type === 'call_start') {
            if (data.from) $scope.to = data.from
            sound_call.play()
            startCall(data)
        } else if (data.type === 'call_answer') {
            sound_call.pause()
        } else if (data.type === 'call_stop') {
            finishCall()
        } else if (data.type === 'video_stop') {
            stopScreenUI()
        }

        activeCall?.messageReceive(data)
    })

    socket.on('close', () => log('CLOSED'))

    socket.on('error', (error) => {
        log('ERROR')
        console.error(error)
    })

    socket.connect(socketUrl)
})