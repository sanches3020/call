app.controller('call', function ($scope, socket, $location, settings) {
    const NAME_STORAGE_KEY = 'call_username'
    const params = new URLSearchParams(location.search)
    const generateName = () => Math.random().toString(36).slice(2, 7)
    const storedName = String(settings.get(NAME_STORAGE_KEY, '') || '').trim()
    const userName = storedName || generateName()
    const linkedName = String($location.search().name || params.get('name') || '').trim()
    const peerName = linkedName && linkedName !== userName ? linkedName : (params.get('peer') || '').trim()
    settings.set(NAME_STORAGE_KEY, userName)
    if (!linkedName) $location.search('name', userName).replace()

    Object.assign($scope, {
        inCall: false,
        showVideo: false,
        sharing: false,
        muted: false,
        selfVideoOn: false,
        stageStatus: 'Ожидание собеседника',
        peers: [],
        incoming: false
    })
    $scope.acceptCall = () => {
        $scope.incoming = false;
        Object.values(calls).forEach(c => c.accept())
    }

    const calls = {}
    const peerState = {}
    let stageOwner = null
    let pinned = null
    const sound_call = new Audio('/sounds/call.mp3')
    sound_call.loop = true
    const playSound = file => new Audio('/sounds/' + file).play().catch(() => {
    })
    const log = (...args) => console.log('[call]', ...args)
    const send = (to, type, message) => socket.send({from: userName, to, type, message})
    const reportError = (context, detail) => console.error('[call] ERROR', context + ':', String((detail && (detail.stack || detail.message || detail.name)) || detail || 'Неизвестная ошибка'))
    const onWindowError = event => reportError('window', event.error || event.message)
    const onUnhandledRejection = event => reportError('promise', event.reason)
    window.addEventListener('error', onWindowError)
    window.addEventListener('unhandledrejection', onUnhandledRejection)
    $scope.$on('$destroy', () => {
        window.removeEventListener('error', onWindowError);
        window.removeEventListener('unhandledrejection', onUnhandledRejection)
    })
    const getPeerState = name => peerState[name] || (peerState[name] = {videoOn: false, muted: false, speaking: false})
    const syncPeers = () => {
        const self = {name: userName, self: true, videoOn: $scope.selfVideoOn, muted: $scope.muted, speaking: false}
        $scope.peers = [self, ...[...new Set([peerName, ...Object.keys(calls)])].filter(n => n && n !== userName).map(name => ({
            name,
            self: false, ...getPeerState(name)
        }))]
    }
    const attachPeerStream = name => {
        const call = calls[name], el = document.getElementById('peer-video-' + name)
        if (call && call.peerStream && el && el.srcObject !== call.peerStream) {
            el.srcObject = call.peerStream;
            el.play().catch(() => {
            })
        }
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
        $scope.stageStatus = owner === 'self' ? (stream === localScreenStream ? 'Вы демонстрируете свой экран' : 'Ваше видео') : (call && call.remoteScreenStream === stream ? 'Демонстрация экрана — ' + owner : 'Видео — ' + owner)
    }
    const clearStage = () => {
        stageOwner = null
        const el = document.getElementById('video1')
        if (el) {
            el.pause();
            el.srcObject = null
        }
        $scope.showVideo = false
        $scope.stageStatus = Object.keys(calls).length ? 'В звонке' : 'Ожидание собеседника'
    }
    const updateStage = () => {
        const next = Object.keys(calls).find(n => calls[n].remoteScreenStream)
        if (next) return setStage(next, calls[next].remoteScreenStream)
        const call = calls[pinned]
        const pinnedStream = pinned === 'self' ? ($scope.sharing ? localScreenStream : ($scope.selfVideoOn ? localCameraStream : null)) : (call && (call.remoteScreenStream || (getPeerState(pinned).videoOn ? call.peerStream : null)))
        if (pinned && pinnedStream) return setStage(pinned, pinnedStream)
        if ($scope.sharing && localScreenStream) return setStage('self', localScreenStream)
        clearStage()
    }
    const removePeer = name => {
        const call = calls[name]
        delete calls[name]
        delete peerState[name]
        $scope.inCall = false
        $scope.incoming = false
        if (pinned === name) pinned = null
        if (stageOwner === name) updateStage()
        syncPeers()
        if (call && call.peer) {
            call.callStop();
            call.send('call_stop')
        }
    }
    $scope.selectPeer = name => {
        pinned = pinned === name ? null : name;
        updateStage()
    }
    const onCallState = (name, state, detail) => $scope.$applyAsync(() => {
        if (state === 'call_incoming') {
            $scope.incoming = true;
            $scope.stageStatus = 'Входящий звонок'
        } else if (state === 'call_start') $scope.stageStatus = detail || 'Вызов...'
        else if (state === 'call_connecting') {
            $scope.incoming = false
            sound_call.pause()
            if (calls[name]?.peer?.connectionState === 'connected') return
            $scope.stageStatus = detail || 'Соединение...'
        } else if (state === 'reconnecting') $scope.stageStatus = detail || 'Восстановление соединения...'
        else if (state === 'call_connected') {
            sound_call.pause();
            if (!stageOwner) $scope.stageStatus = 'В звонке'
        } else if (state === 'video_start') {
            $scope.sharing = true;
            updateStage()
        } else if (state === 'video_play' || state === 'video_stop') updateStage()
        else if (state === 'audio_play' || state === 'camera_play') attachPeerStream(name)
        else if (state === 'audio_start' || state === 'audio_stop') {
            getPeerState(name).speaking = state === 'audio_start';
            syncPeers()
        } else if (['camera_error', 'share_error', 'error'].includes(state)) reportError(name, detail)
        else if (state === 'call_stop') removePeer(name)
    })
    const createCall = (name, initiator) => {
        if (calls[name]) return calls[name]
        const call = new Call(
            (type, message) => send(name, type, message),
            (state, detail) => onCallState(name, state, detail),
            'peer-video-' + name,
            {
                polite: userName > name,
                log: message => log('RTC [' + name + ']:', message)
            })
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
                el.muted = true;
                el.srcObject = stream;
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
        stopLocalScreen();
        playSound('share_screen_off.mp3');
        updateStage()
    }
    $scope.toggleShare = () => {
        if (!$scope.inCall) return
        if ($scope.sharing) return stopShare()
        navigator.mediaDevices.getDisplayMedia({video: true, audio: false}).then(stream => {
            localScreenStream = stream
            stream.getVideoTracks()[0].onended = () => $scope.$applyAsync(stopShare)
            $scope.$applyAsync(() => {
                $scope.sharing = true
                playSound('share_screen.mp3');
                updateStage()
                Object.values(calls).forEach(c => c.shareScreen())
            })
        }).catch(e => $scope.$applyAsync(() => log('SCREEN ERROR:', e.name, e.message)))
    }
    $scope.hangup = () => {
        Object.values(calls).forEach(c => c.hangup())
        Object.keys(calls).forEach(k => delete calls[k])
        Object.keys(peerState).forEach(k => delete peerState[k])
        stopLocalCamera();
        stopLocalScreen()
        pinned = null
        clearStage()
        sound_call.pause()
        Object.assign($scope, {
            inCall: false,
            incoming: false,
            sharing: false,
            selfVideoOn: false,
            muted: false,
            stageStatus: 'Ожидание собеседника'
        })
        syncPeers()
    }
    $scope.toggleFullscreen = () => {
        if ($scope.sharing || !$scope.showVideo) return
        const videoEl = document.getElementById('video1')
        if (document.fullscreenElement) document.exitFullscreen()
        else videoEl?.requestFullscreen().catch(() => {
        })
    }
    const socketUrl = `${location.protocol === 'https:' ? 'wss://' : 'ws://'}${location.host}?name=${encodeURIComponent(userName)}`
    socket.on('open', () => {
        if (peerName) {
            $scope.inCall = true;
            createCall(peerName, true)
        }
        Object.values(calls).forEach(call => call.resume())
    })
    socket.on('message', data => {
        if (typeof data !== 'object' || data === null) return
        if (data.from && ['call_start', 'call_answer', 'call_offer', 'call_candidate', 'call_stop', 'video_stop', 'camera_state', 'audio_state'].includes(data.type)) {
            if (data.type === 'call_start') {
                $scope.inCall = true;
                sound_call.play()
            }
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
            if (data.type === 'call_start' && peerName) syncPeers()
            const call = calls[data.from] || (['call_start', 'call_offer'].includes(data.type) ? createCall(data.from, false) : null)
            call?.messageReceive(data)
        }
    })
    socket.connect(socketUrl)
})
