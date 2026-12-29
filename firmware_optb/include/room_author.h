#ifndef BINU_OB_ROOM_AUTHOR_H
#define BINU_OB_ROOM_AUTHOR_H

#include <stddef.h>
#include <stdint.h>

struct bt_conn;

#define BINU_OB_ROOM_AUTHOR_SLOTS 256
#define BINU_OB_ROOM_AUTHOR_RECORD_LEN 97
#define BINU_OB_ROOM_AUTHOR_REQUEST_MAX 198

/* Char 3, authenticated plaintext only; work is bound to this BLE session. */
int binu_ob_dispatch_room_author(struct bt_conn *conn, uint8_t op,
                                const uint8_t *payload, size_t len,
                                uint8_t *out, size_t max, size_t *out_len);

#endif
