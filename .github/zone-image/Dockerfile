# Lightweight glibc control-plane image for zonecode serve.
# Zone isolation and execution live in the pure zones image (easydev-org/easy-agent-zones);
# this image only talks to zone-daemon over HTTP.
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 HOME=/root

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY zonecode /usr/local/bin/zonecode
RUN set -e; \
    chmod +x /usr/local/bin/zonecode; \
    ln -sfn zonecode /usr/local/bin/zonecode2; \
    /usr/local/bin/zonecode --version

WORKDIR /root
EXPOSE 4096
ENTRYPOINT ["zonecode"]
CMD ["serve", "--hostname", "0.0.0.0", "--port", "4096"]
