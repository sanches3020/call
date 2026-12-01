app.controller('theme', function ($scope) {
    $scope.themes = [
        {value: 'dark', title: 'Тёмная'},
        {value: 'light', title: 'Светлая'},
        {value: 'ocean', title: 'Океан'},
        {value: 'forest', title: 'Лес'}
    ]

    function getTheme() {
        try {
            return localStorage.getItem('theme') || 'dark'
        } catch (e) {
            return 'dark'
        }
    }

    function setTheme(value) {
        try {
            localStorage.setItem('theme', value)
        } catch (e) {}
    }

    function apply(value) {
        if (document.body) {
            document.body.setAttribute('data-theme', value)
            document.body.setAttribute('theme', value)
        } else {
            document.addEventListener('DOMContentLoaded', function () {
                document.body.setAttribute('data-theme', value)
                document.body.setAttribute('theme', value)
            })
        }
    }

    $scope.selected = getTheme()
    apply($scope.selected)

    $scope.select = function (value) {
        $scope.selected = value
        setTheme(value)
        apply(value)
    }
})

;(function () {
    var value = 'dark'
    try {
        value = localStorage.getItem('theme') || 'dark'
    } catch (e) {}
    function apply() {
        if (document.body) {
            document.body.setAttribute('data-theme', value)
            document.body.setAttribute('theme', value)
        } else {
            document.addEventListener('DOMContentLoaded', function () {
                document.body.setAttribute('data-theme', value)
                document.body.setAttribute('theme', value)
            })
        }
    }
    apply()
})()
