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
    const listeners = {open: [], message: [], close: [], error: []}

    const dispatch = (event, data) => {
        $rootScope.$applyAsync(() => listeners[event].forEach(fn => fn(data)))
    }

    const log = (direction, data) => console.log('WS ' + direction, data)

    const open = (url) => {
        ws = new WebSocket(url)
        ws.onopen = () => {
            log('open', url)
            dispatch('open')
        }
        ws.onmessage = (event) => {
            let data
            try {
                data = JSON.parse(event.data)
            } catch {
                data = event.data
            }
            log('<-', data)
            dispatch('message', data)
        }
        ws.onclose = () => {
            log('close', 'переподключение через 2с')
            dispatch('close')
            setTimeout(() => open(url), 2000)
        }
        ws.onerror = (error) => {
            console.error('WS error', error)
            dispatch('error', error)
        }
    }

    return {
        connect: function (url) {
            open(url)
        },
        send: function (data) {
            if (ws && ws.readyState === WebSocket.OPEN) {
                log('->', data)
                ws.send(JSON.stringify(data))
            }
        },
        on: function (event, fn) {
            listeners[event].push(fn)
        }
    }
})
