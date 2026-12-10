# Security policy

This repo's actions and workflows run in other repositories' CI, so we treat security issues here as high priority.

## Reporting a vulnerability

Please report privately through GitHub: on this repo's **Security** tab, choose **Report a vulnerability**. Don't open a public issue.

Include what you found, how to reproduce it, and which commit you tested. We aim to acknowledge reports within 3 business days and will keep you updated until it's resolved.

## Supported versions

Only the latest commit on `main` is supported. Callers pin by commit SHA, so a fix reaches them when they bump their pin; we'll say in the advisory which commit fixes it.
