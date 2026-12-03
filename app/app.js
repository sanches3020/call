const app = angular.module('controller', ['ui.router', 'ngMaterial', 'ngAnimate', 'ngMessages'])

app.config(function ($stateProvider, $urlRouterProvider, $locationProvider, $mdThemingProvider, $mdAriaProvider) {
    $stateProvider
        .state('call', {
            url: '/call',
            templateUrl: 'views/call/index.html',
            controller: 'call',
            resolve: {}
        })

    $urlRouterProvider.otherwise('/call')
    $locationProvider.hashPrefix('')
    $mdAriaProvider.disableWarnings()
    $mdThemingProvider.theme('default').dark()
})