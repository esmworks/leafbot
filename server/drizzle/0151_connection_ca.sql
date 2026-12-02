-- A connection's own certificate authority (public PEM), trusted for that server's TLS only, for servers behind a private or self-signed CA. Null means the system's authorities.
ALTER TABLE "connections" ADD COLUMN "ca" text;
