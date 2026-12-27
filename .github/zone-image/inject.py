import sys

p = sys.argv[1]
s = open(p).read()
inject = """# ---- zonecode CLI ----
COPY zonecode /usr/local/bin/zonecode
RUN set -e; \\
    mkdir -p /lib64; \\
    GLIBC=$(dirname $(ls /nix/store/*-glibc-*/lib/ld-linux-x86-64.so.2 | head -1)); \\
    GCC=$(dirname $(ls /nix/store/*-gcc-*-lib/lib/libstdc++.so.6 | head -1)); \\
    ln -sfn "$GLIBC/ld-linux-x86-64.so.2" /lib64/ld-linux-x86-64.so.2; \\
    mkdir -p /usr/lib/x86_64-linux-gnu; \\
    ln -sfn "$GLIBC"/* /usr/lib/x86_64-linux-gnu/; \\
    ln -sfn "$GCC"/libstdc++.so.6* "$GCC"/libgcc_s.so.1* /usr/lib/x86_64-linux-gnu/ 2>/dev/null || true; \\
    chmod +x /usr/local/bin/zonecode; \\
    ln -sfn zonecode /usr/local/bin/zonecode2; \\
    /usr/local/bin/zonecode --version

"""
if "COPY zonecode" not in s:
    s = s.replace("WORKDIR /root", inject + "WORKDIR /root")
open(p, "w").write(s)
