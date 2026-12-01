app.controller('sheet', function ($scope, $mdBottomSheet, params, api) {
    $scope.params = params || {}
    $scope.name = ''

    $scope.submit = function () {
        api.success('Сохранено')
        $mdBottomSheet.hide({name: $scope.name})
    }

    $scope.cancel = function () {
        $mdBottomSheet.cancel()
    }
})
