const app = angular.module('controller', ['ui.router', 'ngMaterial', 'ngAnimate', 'ngMessages'])

app.config(function ($stateProvider, $urlRouterProvider, $locationProvider, $mdThemingProvider, $mdAriaProvider) {
    $stateProvider
        .state('home', {
            url: '/home',
            templateUrl: 'views/home/index.html',
            controller: 'home',
            resolve: {}
        })

    $urlRouterProvider.otherwise('/home')
    $locationProvider.hashPrefix('')
    $mdAriaProvider.disableWarnings()
    $mdThemingProvider.theme('default').dark()
})
