// The relay tunnel's C interface; see crates/phone-tunnel/src/lib.rs for what each call does.
#include <stdint.h>

uint64_t lb_tunnel_open(const char *relay_url, const char *account_url, const char *account_token,
                        const char *server, const uint8_t *key, const char *device);
char *lb_tunnel_state(uint64_t handle, uint64_t wait_ms);
void lb_tunnel_close(uint64_t handle);
char *lb_key_thumbprint(const uint8_t *key);
void lb_string_free(char *s);
