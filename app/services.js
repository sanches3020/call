app.service('settings', function () {
    const safe = (fn, fallback) => {
        try {
            return fn()
        } catch {
            return fallback
        }
    }
    this.get = (key, fallback = null) => safe(() => localStorage.getItem(key) ?? fallback, fallback)
    this.set = (key, value) => safe(() => (localStorage.setItem(key, value), value), value)
    this.getJson = (key, fallback = null) => safe(() => {
        const raw = localStorage.getItem(key)
        return raw === null ? fallback : JSON.parse(raw)
    }, fallback)
    this.setJson = (key, value) => safe(() => (localStorage.setItem(key, JSON.stringify(value)), value), value)
    this.remove = (key) => safe(() => localStorage.removeItem(key))
})

app.factory('dialog', function ($rootScope, $mdDialog) {
    return function (ctrl, tmpl, data, ev) {
        return $mdDialog.show({
            controller: ctrl,
            templateUrl: tmpl + '/index.html',
            targetEvent: ev || null,
            focusOnOpen: false,
            clickOutsideToClose: true,
            multiple: true,
            scope: $rootScope.$new(),
            locals: {
                params: data || {}
            }
        })
    }
})


app.factory('sheet', function ($rootScope, $document, $mdBottomSheet) {
    return function (ctrl, tmpl, data) {
        const promise = $mdBottomSheet.show({
            controller: ctrl,
            templateUrl: tmpl + '/index.html',
            scope: $rootScope.$new(),
            clickOutsideToClose: true,
            escapeToClose: true,
            locals: {
                params: data ?? {}
            }
        })

        const onKey = (event) => event.keyCode === 27 && $mdBottomSheet.cancel()

        $document.on('keydown', onKey)
        promise.finally(() => $document.off('keydown', onKey)).catch(angular.noop)

        return promise
    }
})

app.factory('randId', function () {
    return function randId() {
        return 'id-' + Math.random().toString(36).slice(2, 10)
    }
})

app.factory('socket', function ($rootScope) {
    let ws = null
    let url = null
    let attempt = 0
    let reconnectTimer = null
    let manualClose = false
    const pendingLogs = []
    const listeners = {open: [], message: [], close: [], error: [], reconnecting: []}

    const dispatch = (event, data) => {
        $rootScope.$applyAsync(() => (listeners[event] || []).forEach(fn => fn(data)))
    }

    const flushLogs = () => {
        while (pendingLogs.length && ws && ws.readyState === WebSocket.OPEN) {
            const entry = pendingLogs.shift()
            try {
                ws.send(JSON.stringify(entry))
            } catch (_) {
                break
            }
        }
    }

    const clearTimer = () => {
        if (reconnectTimer) {
            clearTimeout(reconnectTimer)
            reconnectTimer = null
        }
    }

    const backoff = (n) => Math.min(30000, 1000 * Math.pow(2, n)) + Math.floor(Math.random() * 500)

    const scheduleReconnect = () => {
        if (manualClose || !url) return
        const delay = backoff(attempt++)
        dispatch('reconnecting', {attempt, delay})
        clearTimer()
        reconnectTimer = setTimeout(open, delay)
    }

    const open = () => {
        if (!url || manualClose) return
        clearTimer()
        try {
            ws = new WebSocket(url)
        } catch (error) {
            dispatch('error', error)
            scheduleReconnect()
            return
        }
        ws.onopen = () => {
            attempt = 0
            dispatch('open')
            flushLogs()
        }
        ws.onmessage = (event) => {
            let data
            try {
                data = JSON.parse(event.data)
            } catch {
                data = event.data
            }
            dispatch('message', data)
        }
        ws.onclose = (event) => {
            dispatch('close', event)
            scheduleReconnect()
        }
        ws.onerror = (error) => dispatch('error', error)
    }

    return {
        connect: function (target) {
            url = target
            manualClose = false
            attempt = 0
            clearTimer()
            if (ws) {
                try {
                    ws.onclose = null
                    ws.close()
                } catch (_) {
                }
                ws = null
            }
            open()
        },
        disconnect: function () {
            manualClose = true
            clearTimer()
            if (ws) {
                try {
                    ws.close()
                } catch (_) {
                }
                ws = null
            }
        },
        send: function (data) {
            if (ws && ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify(data))
                return true
            }
            if (data && data.type === 'client_error') {
                pendingLogs.push(data)
                if (pendingLogs.length > 50) pendingLogs.shift()
            }
            return false
        },
        isOpen: function () {
            return !!ws && ws.readyState === WebSocket.OPEN
        },
        on: function (event, fn) {
            (listeners[event] || (listeners[event] = [])).push(fn)
        }
    }
})
