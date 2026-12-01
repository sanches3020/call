function clone(value) {
    return value ? JSON.parse(JSON.stringify(value)) : null
}

app.run(function ($rootScope) {
    $rootScope.in_progress = false
})
