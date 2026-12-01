app.controller('main', function ($scope, $rootScope, $state, dialog, settings) {
    $rootScope.in_progress = false
    $scope.is_menu_open = settings.get('menu_open') === '1'
    $scope.rightOpen = false
    $scope.bottomOpen = false

    $scope.toggleRight = function () {
        $scope.rightOpen = !$scope.rightOpen
    }

    $scope.toggleBottom = function () {
        $scope.bottomOpen = !$scope.bottomOpen
    }

    $scope.menu = [
        {title: 'Домашняя', state: 'home', icon: 'home'}
    ]

    $scope.toggleMenu = function () {
        $scope.is_menu_open = !$scope.is_menu_open
        settings.set('menu_open', $scope.is_menu_open ? '1' : '0')
    }

    $scope.openMenu = function (item) {
        if (item && item.state) $state.go(item.state)
    }
})