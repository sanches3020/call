app.controller('home', function ($scope, api, dialog, sheet, randId) {
    $scope.autoQuery = ''
    $scope.demoSelect = null
    $scope.sortKey = 'name'
    $scope.sortDesc = false

    $scope.tableRows = [
        {name: 'Дизайн-система', kind: 'Проект', size: 12, status: 'Активен'},
        {name: 'Мобильное приложение', kind: 'Проект', size: 34, status: 'В работе'},
        {name: 'Серверная часть', kind: 'Сервис', size: 8, status: 'Активен'},
        {name: 'Тесты', kind: 'Задача', size: 3, status: 'Готово'},
        {name: 'Документация', kind: 'Задача', size: 1, status: 'Готово'},
        {name: 'Релиз', kind: 'Задача', size: 2, status: 'В работе'}
    ]

    const categories = ['Дизайн', 'Разработка', 'Тестирование', 'Документация', 'Поддержка', 'Аналитика']

    $scope.openDialog = function (ev) {
        dialog('dialog', 'views/dialog', {
            randomId: randId()
        }, ev)
    }

    $scope.openSheet = function () {
        sheet('sheet', 'views/sheet', {
            randomId: randId()
        })
    }

    $scope.autoSearch = function (text) {
        const q = (text || '').toLowerCase()
        return categories.filter((item) => item.toLowerCase().indexOf(q) > -1)
    }

    $scope.sortBy = function (key) {
        const same = $scope.sortKey === key
        $scope.sortKey = key
        $scope.sortDesc = same ? !$scope.sortDesc : false
    }

    $scope.sortClass = function (key) {
        if ($scope.sortKey !== key) return ''
        return $scope.sortDesc ? 'desc' : 'asc'
    }

    $scope.back = function () {
        window.history.back()
    }

    $scope.loadPage = function () {
        api.get('api/page').then(function (response) {
            $scope.page = response
        })
    }
})
