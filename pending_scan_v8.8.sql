/*  Pending Scan  (split schema) — Snowflake APP_PROD  [REVISED v8.8]
    -----------------------------------------------------------------------
    v8.7: Box status (the pill on the admin box page: pending_scan,
          pending_slabbing, pending_customer_support, …) from ADMIN.BOXES.status.
          boxes_by_bin per box = "id (cards, N scanned, status)",
          e.g. "#209: 2720 (12, 0 scanned, pending_slabbing)".
    v8.6: Box scan status — boxes_by_bin now carries scanned cards per box
          (e.g. "#45: 1021 (12, 8 scanned), 1022 (8, 0 scanned)"), same
          "scanned" rule as the order (card status = pending_grading).
          New columns: boxes_scanned (boxes fully scanned), boxes_started.
    v8.5: Boxes per order — box_count + boxes_by_bin
          (e.g. "#45: 1021 (12), 1022 (8) | #9502: 2210 (3)" = box id (cards in order)).
          Boxes with no bin show under "No bin".
    v8.4: priority column — P1 / P2 / P3 parsed from purchase_location
          (e.g. "po 4732 1-99 pkmn p1" -> 'P1'); NULL if no tag.
    v8.3: Admin-created orders included — order header (number/kind/user/subtotal)
          now COALESCEs PUBLIC.CATEGORY_ORDERS -> PUBLIC.ORDERS -> ADMIN.ORDERS,
          LEFT JOINed instead of inner-joined. orders.kind 'submit' -> 'submission'.
          purchase_location = ADMIN.ORDERS field, fallback to latest
          "purchase info updated" note; lower-cased so new orders display/parse like old.
          Payments matched on category_order_id OR order_id. Users LEFT JOINed.
    v8.2: order_links reads ADMIN.ORDER_ITEMS only.
    v8.1: Dropped PUBLIC.ITEMS read; OPERATION_LOGS pre-filtered to the order's cards.
    v8:   Slim column lists, semi-joins, QUALIFY, driven off pending.
    v7:   ADMIN.ORDER_ITEMS added as a link source.
    v5:   in_process_days = weekdays, start exclusive, today inclusive.
    -----------------------------------------------------------------------  */
WITH
pending_base AS (
  SELECT id AS order_id, number, kind, user_id, subtotal_cents,
         purchase_location AS purchase_location_field, due_date, processed_at, status
  FROM   APP_PROD.ADMIN.ORDERS
  WHERE  status = 'pending_scan'
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),

purchase_log_note AS (   -- latest "purchase info updated" note per pending order
  SELECT order_id,
         COALESCE(
           NULLIF(REGEXP_SUBSTR(note, '(po[[:space:]]*[0-9]+.*)$', 1, 1, 'ei'), ''),
           NULLIF(TRIM(REGEXP_REPLACE(note, '^.*purchase info updated[[:space:]]*[:-]?[[:space:]]*', '', 1, 1, 'i')), '')
         ) AS purchase_location_log
  FROM   APP_PROD.ADMIN.OPERATION_LOGS
  WHERE  created_at >= DATEADD('day', -180, CURRENT_TIMESTAMP())
    AND  kind = 'note'
    AND  note ILIKE '%purchase info updated%'
    AND  order_id IN (SELECT order_id FROM pending_base)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
  QUALIFY ROW_NUMBER() OVER (PARTITION BY order_id ORDER BY created_at DESC, id DESC) = 1
),

pending AS (
  SELECT b.order_id, b.number, b.kind, b.user_id, b.subtotal_cents,
         b.due_date, b.processed_at, b.status,
         NULLIF(LOWER(TRIM(COALESCE(NULLIF(TRIM(b.purchase_location_field), ''),
                                    pl.purchase_location_log))), '') AS purchase_location
  FROM   pending_base b
  LEFT   JOIN purchase_log_note pl ON pl.order_id = b.order_id
),

order_links AS (   -- ADMIN.ORDER_ITEMS covers 100% of pending orders (95/95, 2026-09-25)
  SELECT DISTINCT order_id, card_id AS item_id
  FROM   APP_PROD.ADMIN.ORDER_ITEMS
  WHERE  order_id IN (SELECT order_id FROM pending)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),

cards_slim AS (
  SELECT id, is_pre_graded, status, storage_bin_id, box_id
  FROM   APP_PROD.ADMIN.CARDS
  WHERE  id IN (SELECT item_id FROM order_links)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),

order_cards AS (
  SELECT l.order_id, l.item_id,
         c.id AS card_id, c.is_pre_graded, c.status AS card_status,
         c.storage_bin_id, c.box_id
  FROM   order_links l
  LEFT   JOIN cards_slim c ON c.id = l.item_id
  WHERE  COALESCE(c.status, '') <> 'archived'
),

card_counts AS (
  SELECT order_id,
         COUNT(DISTINCT item_id)                                     AS total_cards,
         COUNT(CASE WHEN is_pre_graded = FALSE THEN 1 END)           AS raw_count,
         COUNT(CASE WHEN is_pre_graded = TRUE  THEN 1 END)           AS graded_count,
         COUNT(CASE WHEN card_status = 'pending_grading' THEN 1 END) AS scanned_count,
         COUNT(CASE WHEN card_id IS NULL THEN 1 END)                 AS items_no_card
  FROM   order_cards
  GROUP  BY order_id
),

/* ====== Order header: consumer copies first, admin fallback ====== */
orders_co AS (
  SELECT id, number, kind, user_id, subtotal_cents, processed_at
  FROM   APP_PROD.PUBLIC.CATEGORY_ORDERS
  WHERE  id IN (SELECT order_id FROM pending)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),
orders_po AS (
  SELECT id, number, kind, user_id, subtotal_cents
  FROM   APP_PROD.PUBLIC.ORDERS
  WHERE  id IN (SELECT order_id FROM pending)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),
orders_m AS (
  SELECT p.order_id                                                AS id,
         COALESCE(co.number, po.number, p.number)                  AS number,
         CASE COALESCE(co.kind, po.kind, p.kind)
              WHEN 'submit' THEN 'submission'
              ELSE COALESCE(co.kind, po.kind, p.kind)
         END                                                       AS kind,
         COALESCE(co.user_id, po.user_id, p.user_id)               AS user_id,
         COALESCE(co.subtotal_cents, po.subtotal_cents, p.subtotal_cents) AS subtotal_cents,
         co.processed_at                                           AS co_processed_at
  FROM   pending p
  LEFT   JOIN orders_co co ON co.id = p.order_id
  LEFT   JOIN orders_po po ON po.id = p.order_id
),

in_process AS (   -- weekdays elapsed: start_date exclusive, CURRENT_DATE inclusive
  SELECT order_id, start_date,
         CASE WHEN start_date IS NULL THEN NULL ELSE
             (   FLOOR((DATEDIFF(day, '2000-01-03'::date, CURRENT_DATE) + 1) / 7) * 5
               + LEAST(MOD(DATEDIFF(day, '2000-01-03'::date, CURRENT_DATE) + 1, 7), 5) )
           - (   FLOOR((DATEDIFF(day, '2000-01-03'::date, start_date) + 1) / 7) * 5
               + LEAST(MOD(DATEDIFF(day, '2000-01-03'::date, start_date) + 1, 7), 5) )
         END AS in_process_days
  FROM (
    SELECT p.order_id,
           COALESCE(
             CONVERT_TIMEZONE('UTC','America/Los_Angeles', p.processed_at)::date,
             CONVERT_TIMEZONE('UTC','America/Los_Angeles', om.co_processed_at)::date
           ) AS start_date
    FROM   pending p
    LEFT   JOIN orders_m om ON om.id = p.order_id
  )
),

scan_logs AS (
  SELECT card_id, user_id, finished_at
  FROM   APP_PROD.ADMIN.OPERATION_LOGS
  WHERE  kind = 'scan_picture'
    AND  finished_at >= DATEADD(day, -2, CURRENT_TIMESTAMP)
    AND  card_id IN (SELECT item_id FROM order_links)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),

first_scan AS (
  SELECT oc.order_id, sl.user_id AS scanner_id, sl.finished_at AS first_scan_at
  FROM   order_cards oc
  JOIN   scan_logs   sl ON sl.card_id = oc.item_id
  QUALIFY ROW_NUMBER() OVER (PARTITION BY oc.order_id ORDER BY sl.finished_at) = 1
),

latest_pt AS (   -- consumer payments on category_order_id, admin/legacy on order_id
  SELECT order_id, stripe_cents, wallet_cents
  FROM (
    SELECT category_order_id AS order_id, stripe_cents, wallet_cents, created_at
    FROM   APP_PROD.PUBLIC.PAYMENT_TRANSACTIONS
    WHERE  category_order_id IN (SELECT order_id FROM pending)
      AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
    UNION ALL
    SELECT order_id, stripe_cents, wallet_cents, created_at
    FROM   APP_PROD.PUBLIC.PAYMENT_TRANSACTIONS
    WHERE  order_id IN (SELECT order_id FROM pending)
      AND  category_order_id IS NULL
      AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
  )
  QUALIFY ROW_NUMBER() OVER (PARTITION BY order_id ORDER BY created_at DESC) = 1
),

boxes_slim AS (
  SELECT id, bin_id, LOWER(status) AS box_status
  FROM   APP_PROD.ADMIN.BOXES
  WHERE  id IN (SELECT box_id FROM order_cards WHERE box_id IS NOT NULL)
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
),

bin_dedup AS (
  SELECT DISTINCT order_id, bin_id FROM (
    SELECT oc.order_id, oc.storage_bin_id AS bin_id FROM order_cards oc
    UNION ALL
    SELECT oc.order_id, bx.bin_id FROM order_cards oc JOIN boxes_slim bx ON bx.id = oc.box_id
  )
  WHERE (bin_id BETWEEN 1 AND 551 OR bin_id BETWEEN 9501 AND 10500)
    AND bin_id IN (SELECT id FROM APP_PROD.ADMIN.BINS WHERE NOT COALESCE(_SNOWFLAKE_DELETED, FALSE))
),

bin_list AS (
  SELECT order_id,
         LISTAGG('#' || bin_id, '; ') WITHIN GROUP (ORDER BY bin_id) AS bins,
         MAX(CASE WHEN rn = 1 THEN '#' || bin_id END) AS bin_1,
         MAX(CASE WHEN rn = 2 THEN '#' || bin_id END) AS bin_2,
         MAX(CASE WHEN rn = 3 THEN '#' || bin_id END) AS bin_3,
         MAX(CASE WHEN rn = 4 THEN '#' || bin_id END) AS bin_4,
         MAX(CASE WHEN rn = 5 THEN '#' || bin_id END) AS bin_5
  FROM (SELECT order_id, bin_id,
               ROW_NUMBER() OVER (PARTITION BY order_id ORDER BY bin_id) AS rn
        FROM bin_dedup)
  GROUP BY order_id
),

box_dedup AS (   -- one row per order + box, with its bin, # of this order's cards in it, and how many are scanned
  SELECT oc.order_id, oc.box_id, bx.bin_id, bx.box_status,
         COUNT(DISTINCT oc.item_id)                                                   AS box_cards,
         COUNT(DISTINCT CASE WHEN oc.card_status = 'pending_grading' THEN oc.item_id END) AS box_scanned,
         COUNT(DISTINCT CASE WHEN oc.is_pre_graded = FALSE THEN oc.item_id END)       AS box_raw,
         COUNT(DISTINCT CASE WHEN oc.is_pre_graded = TRUE  THEN oc.item_id END)       AS box_graded
  FROM   order_cards oc
  LEFT   JOIN boxes_slim bx ON bx.id = oc.box_id
  WHERE  oc.box_id IS NOT NULL
  GROUP  BY oc.order_id, oc.box_id, bx.bin_id, bx.box_status
),

box_list AS (    -- boxes grouped under their bin
  SELECT order_id,
         SUM(n_boxes)      AS box_count,
         SUM(n_box_done)   AS boxes_scanned,
         SUM(n_box_start)  AS boxes_started,
         LISTAGG(bin_label || ': ' || boxes, ' | ')
           WITHIN GROUP (ORDER BY bin_sort) AS boxes_by_bin
  FROM (
    SELECT order_id,
           COALESCE('#' || bin_id::varchar, 'No bin') AS bin_label,
           COALESCE(bin_id, 999999999)                AS bin_sort,
           COUNT(*)                                   AS n_boxes,
           COUNT(CASE WHEN box_scanned >= box_cards THEN 1 END)                 AS n_box_done,
           COUNT(CASE WHEN box_scanned > 0 AND box_scanned < box_cards THEN 1 END) AS n_box_start,
           LISTAGG(box_id::varchar || ' (' || box_cards || ', ' || box_scanned || ' scanned, '
                   || box_raw || ' raw, ' || box_graded || ' graded'
                   || COALESCE(', ' || box_status, '') || ')', ', ')
             WITHIN GROUP (ORDER BY box_id)           AS boxes
    FROM   box_dedup
    GROUP  BY order_id, bin_id
  )
  GROUP BY order_id
),

users_slim AS (
  SELECT id, first_name, last_name
  FROM   APP_PROD.PUBLIC.USERS
  WHERE  (id IN (SELECT user_id FROM orders_m) OR id IN (SELECT scanner_id FROM first_scan))
    AND  NOT COALESCE(_SNOWFLAKE_DELETED, FALSE)
)

SELECT
  'https://admin.arenaclub.com/orders/' || p.order_id      AS url,
  o.number                                                 AS order_number,
  p.status                                                 AS status,
  UPPER(REGEXP_SUBSTR(p.purchase_location,
        '(^|[^a-z0-9])(p[123])([^a-z0-9]|$)', 1, 1, 'e', 2))  AS priority,
  p.purchase_location                                      AS purchase_location,
  UPPER(REGEXP_SUBSTR(p.purchase_location, 'po\\s*[0-9]+'))               AS po_number,
  TRIM(REGEXP_REPLACE(p.purchase_location, '[Pp][Oo]\\s*[0-9]+\\s*', '')) AS purchase_location_note,
  CASE
    WHEN RLIKE(p.purchase_location, '.*\\bspc\\b.*')
      THEN trim('Special ' ||
             initcap(coalesce(
               REGEXP_SUBSTR(p.purchase_location, 'spc\\s+(\\w+)', 1, 1, 'e'), '')))
    WHEN RLIKE(p.purchase_location, '.*\\bpkmn\\b.*') THEN 'Pokemon'
    WHEN RLIKE(p.purchase_location, '.*\\bscr\\b.*')  THEN 'Soccer'
    WHEN RLIKE(p.purchase_location, '.*\\bbb\\b.*')   THEN 'Baseball'
    WHEN RLIKE(p.purchase_location, '.*\\bbk\\b.*')   THEN 'Basketball'
    WHEN RLIKE(p.purchase_location, '.*\\bfb\\b.*')   THEN 'Football'
    WHEN RLIKE(p.purchase_location, '.*\\bms\\b.*')   THEN 'Multi-Sport'
    WHEN RLIKE(p.purchase_location, '.*\\bop\\b.*')   THEN 'One Piece'
    WHEN RLIKE(p.purchase_location, '.*\\bdbz\\b.*')  THEN 'Dragon Ball Z'
    WHEN RLIKE(p.purchase_location, '.*\\bdis\\b.*')  THEN 'Disney'
    WHEN RLIKE(p.purchase_location, '.*\\bmar\\b.*')  THEN 'Marvel'
    WHEN RLIKE(p.purchase_location, '.*\\bygo\\b.*')  THEN 'Yu-Gi-Oh!'
    ELSE p.purchase_location
  END                                                      AS category,
  u.first_name || ' ' || u.last_name                       AS full_name,
  CASE
    WHEN o.kind = 'submission'
     AND o.user_id = '00838bfd-7979-41bd-81f5-c6777c32d6c4'
    THEN 'slabpack_grade_and_vault'
    WHEN o.kind = 'submission'
     AND o.user_id <> '00838bfd-7979-41bd-81f5-c6777c32d6c4'
     AND COALESCE(lp.stripe_cents + lp.wallet_cents, 0) > 0
    THEN 'grade_and_vault_paid'
    WHEN o.kind = 'submission'
     AND o.user_id <> '00838bfd-7979-41bd-81f5-c6777c32d6c4'
     AND COALESCE(lp.stripe_cents + lp.wallet_cents, 0) = 0
    THEN 'grade_and_vault_promo'
    WHEN o.kind = 'submit_and_return' AND o.subtotal_cents > 0
    THEN 'grade_and_return_paid'
    WHEN o.kind = 'submit_and_return' AND o.subtotal_cents = 0
    THEN 'grade_and_return_promo'
  END                                                      AS order_kind,
  CONVERT_TIMEZONE('UTC','America/Los_Angeles', p.due_date)::date  AS due_date,
  ip.start_date                                            AS in_process_start,
  ip.in_process_days::int                                  AS in_process_days,
  cc.raw_count                                             AS "RAW",
  cc.graded_count                                          AS graded,
  cc.scanned_count                                         AS scanned,
  cc.total_cards                                           AS total_cards,
  cc.items_no_card                                         AS items_no_card,
  ROUND(
    CASE WHEN COALESCE(cc.total_cards, 0) = 0 THEN 0
         ELSE cc.scanned_count * 100.0 / cc.total_cards END , 2)  AS pct_scanned,
  su.first_name || ' ' || su.last_name                     AS first_scanned_by,
  fs.first_scan_at::timestamp                              AS first_scan_time,
  bl.bins                                                  AS total_bins,
  bl.bin_1                                                 AS bin_1,
  bl.bin_2                                                 AS bin_2,
  bl.bin_3                                                 AS bin_3,
  bl.bin_4                                                 AS bin_4,
  bl.bin_5                                                 AS bin_5,
  bxl.box_count                                            AS box_count,
  bxl.boxes_scanned                                        AS boxes_scanned,
  bxl.boxes_started                                        AS boxes_started,
  bxl.boxes_by_bin                                         AS boxes_by_bin
FROM   pending     p
JOIN   orders_m    o  ON o.id  = p.order_id
LEFT   JOIN users_slim  u  ON u.id  = o.user_id
LEFT   JOIN latest_pt   lp ON lp.order_id = p.order_id
LEFT   JOIN card_counts cc ON cc.order_id = p.order_id
LEFT   JOIN in_process  ip ON ip.order_id = p.order_id
LEFT   JOIN first_scan  fs ON fs.order_id = p.order_id
LEFT   JOIN users_slim  su ON su.id       = fs.scanner_id
LEFT   JOIN bin_list    bl ON bl.order_id = p.order_id
LEFT   JOIN box_list    bxl ON bxl.order_id = p.order_id
WHERE  1 = 1
[[ AND EXISTS (SELECT 1 FROM bin_dedup bd WHERE bd.order_id = p.order_id AND bd.bin_id IN ({{bin_numbers}})) ]]
ORDER  BY due_date ASC
LIMIT  1048575;