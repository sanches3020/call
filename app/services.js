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

app.service('api', function ($http, $q, $mdToast, $rootScope) {
    function begin() {
        $rootScope.in_progress = true
    }

    function end() {
        $rootScope.in_progress = false
    }

    function prepareUrl(url) {
        if (url.startsWith('/'))
            url = url.substring(1)
        if (!url.startsWith('http'))
            url = '/' + url
        return url
    }

    function showMessage(message, styleClass = 'red-toast') {
        if (message == null) message = 'Ошибка'
        $mdToast.show($mdToast.simple()
            .toastClass(styleClass)
            .position('top right')
            .textContent(message)
            .hideDelay(3000))
    }

    this.success = function (message = 'Сохранено') {
        showMessage(message, 'green-toast')
    }

    this.error = function (message) {
        showMessage(message, 'red-toast')
    }

    function unwrap(response) {
        return response.data
    }

    function catchError(response) {
        showMessage(response.data?.message)
        return $q.reject(response)
    }

    this.get = function (url, params) {
        begin()
        url = prepareUrl(url)
        return $http.get(url, {params: Object.assign({}, params)})
            .then(unwrap)
            .catch(catchError)
            .finally(end)
    }

    this.post = function (url, data, params) {
        begin()
        url = prepareUrl(url)
        return $http.post(url, data, {params: Object.assign({}, params)})
            .then(unwrap)
            .catch(catchError)
            .finally(end)
    }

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
