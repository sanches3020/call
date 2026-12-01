app.controller('dialog', function ($scope, $mdDialog, params, api) {
    $scope.params = params || {}
    $scope.name = ''

    $scope.submit = function () {
        api.post('api/dialog', {
            name: $scope.name
        }).then(function (response) {
            $mdDialog.hide(response)
        })
    }

    $scope.cancel = function () {
        $mdDialog.cancel()
    }
})
