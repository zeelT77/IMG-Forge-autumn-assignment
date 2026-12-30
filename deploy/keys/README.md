Private keys live here. Git ignores them.

`github-app.pem` is written by `tracker/cmd/github-setup`. On a Linux server, let the
Tracker container read it: `sudo chown 10001 github-app.pem`
