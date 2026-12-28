import sys

p = sys.argv[1]
s = open(p).read()
inject = """# ---- zonecode CLI ----
COPY zonecode /usr/local/bin/zonecode
RUN set -e; \\
    chmod +x /usr/local/bin/zonecode; \\
    ln -sfn zonecode /usr/local/bin/zonecode2; \\
    /usr/local/bin/zonecode --version

"""
if "COPY zonecode" not in s:
    s = s.replace("WORKDIR /root", inject + "WORKDIR /root")
open(p, "w").write(s)
