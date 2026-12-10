# Images the wp-stack action pulls itself, pinned by digest. Not built: this
# file exists so Dependabot (docker, /.github/actions/wp-stack/images) moves
# the digests when a tag is republished. override.mjs reads the FROM lines.
# wp-env pulls its own MariaDB, WordPress and CLI images.

FROM mysql:8.0@sha256:7dcddc01f13bab2f15cde676d44d01f61fc9f99fe7785e86196dfc07d358ae2b AS mysql-8.0
FROM mysql:8.4@sha256:dda33f32f0a2dce4cdbf3ffc3ea4db2a99d8f3fa4f22ad41986995f5b9fa46e5 AS mysql-8.4
FROM redis:7.4-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe AS redis
