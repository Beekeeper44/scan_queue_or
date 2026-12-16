/*  Scan Queue — Order status lookup (Snowflake APP_PROD)   [v2]
    -----------------------------------------------------------------------
    For orders that LEFT the Pending Scan question (their status moved on).
    The app passes the order numbers it still has assigned:
      {{order_numbers}}  Text variable, comma separated, e.g. 24455677,24540906
    Returns each order's live status and its boxes with how many cards are
    scanned (a scan_picture log exists for the card) and each box's status:
      boxes_by_bin = "#209: 48 (3, 3 scanned, 0 raw, 3 graded, pending_slabbing)"
      all_scanned  = TRUE when every card in the order has been scanned
    -----------------------------------------------------------------------  */
WITH
wanted AS (
  SELECT DISTINCT TRIM(s.value) AS num
  FROM   TABLE(SPLIT_TO_TABLE({{order_numbers}}, ',')) s
  WHERE  TRIM(s.value) <> ''
),
ord AS (
  SELECT id AS order_id, number::varchar AS order_number, LOWER(status) AS status
  FROM   APP_PROD.ADMIN.ORDERS
  WHERE  number::varchar IN (SELECT num FROM wanted)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),
links AS (
  SELECT DISTINCT order_id, card_id
  FROM   APP_PROD.ADMIN.ORDER_ITEMS
  WHERE  order_id IN (SELECT order_id FROM ord)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),
cards AS (
  SELECT l.order_id, c.id AS card_id, c.box_id, c.storage_bin_id, c.is_pre_graded
  FROM   links l
  JOIN   APP_PROD.ADMIN.CARDS c ON c.id = l.card_id
  WHERE  NOT COALESCE(c._SNOWFLAKE_DELETED, FALSE)
    AND  COALESCE(c.status, '') <> 'archived'
),
scanned AS (   -- a card counts as scanned once it has a scan_picture log
  SELECT DISTINCT card_id
  FROM   APP_PROD.ADMIN.OPERATION_LOGS
  WHERE  kind = 'scan_picture'
    AND  card_id IN (SELECT card_id FROM cards)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),
boxes AS (
  SELECT id, bin_id, LOWER(status) AS box_status
  FROM   APP_PROD.ADMIN.BOXES
  WHERE  id IN (SELECT box_id FROM cards WHERE box_id IS NOT NULL)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),
per_box AS (
  SELECT c.order_id, c.box_id, b.bin_id, b.box_status,
         COUNT(DISTINCT c.card_id)                                          AS box_cards,
         COUNT(DISTINCT CASE WHEN s.card_id IS NOT NULL THEN c.card_id END) AS box_scanned,
         COUNT(DISTINCT CASE WHEN c.is_pre_graded = FALSE THEN c.card_id END) AS box_raw,
         COUNT(DISTINCT CASE WHEN c.is_pre_graded = TRUE  THEN c.card_id END) AS box_graded
  FROM   cards c
  LEFT   JOIN boxes   b ON b.id = c.box_id
  LEFT   JOIN scanned s ON s.card_id = c.card_id
  WHERE  c.box_id IS NOT NULL
  GROUP  BY c.order_id, c.box_id, b.bin_id, b.box_status
),
per_bin AS (
  SELECT order_id, COALESCE('#' || bin_id::varchar, 'No bin') AS bin_label, COALESCE(bin_id, 999999999) AS bin_sort,
         LISTAGG(box_id::varchar || ' (' || box_cards || ', ' || box_scanned || ' scanned, '
                 || box_raw || ' raw, ' || box_graded || ' graded'
                 || COALESCE(', ' || box_status, '') || ')', ', ') WITHIN GROUP (ORDER BY box_id) AS boxes
  FROM   per_box
  GROUP  BY order_id, bin_id
),
totals AS (
  SELECT c.order_id, COUNT(DISTINCT c.card_id) AS total_cards,
         COUNT(DISTINCT CASE WHEN s.card_id IS NOT NULL THEN c.card_id END) AS scanned
  FROM   cards c LEFT JOIN scanned s ON s.card_id = c.card_id
  GROUP  BY c.order_id
)
SELECT o.order_number                                              AS order_number,
       o.status                                                    AS status,
       COALESCE(t.total_cards, 0)                                  AS total_cards,
       COALESCE(t.scanned, 0)                                      AS scanned,
       COALESCE(t.total_cards, 0) > 0 AND t.scanned >= t.total_cards AS all_scanned,
       (SELECT LISTAGG(pb.bin_label || ': ' || pb.boxes, ' | ') WITHIN GROUP (ORDER BY pb.bin_sort)
          FROM per_bin pb WHERE pb.order_id = o.order_id)          AS boxes_by_bin
FROM   ord o
LEFT   JOIN totals t ON t.order_id = o.order_id
ORDER  BY o.order_number;
