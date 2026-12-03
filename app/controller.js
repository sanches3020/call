app.controller('main', function ($scope, $state, settings) {
    $scope.is_menu_open = settings.get('menu_open') === '1'

    $scope.menu = [
        {title: 'Звонок', state: 'call', icon: 'call'}
    ]

    $scope.toggleMenu = function () {
        $scope.is_menu_open = !$scope.is_menu_open
        settings.set('menu_open', $scope.is_menu_open ? '1' : '0')
    }

    $scope.openMenu = function (item) {
        if (item && item.state) $state.go(item.state)
    }
})