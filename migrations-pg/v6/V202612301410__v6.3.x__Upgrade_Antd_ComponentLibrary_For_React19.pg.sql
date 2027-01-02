-- Upgrade Ant Design (antd) ComponentLibrary catalog entry from 5.20.2 to 5.29.3
-- so antd's bundled isFragment() recognizes React 19's Symbol.for('react.transitional.element')
-- in addition to React 18's Symbol.for('react.element'), keeping Fragment children working on
-- both MJ 6.3 (React 19) and MJ 6.2 (React 18.2) hosts.

UPDATE "${flyway:defaultSchema}"."ComponentLibrary"
SET
    "Version" = '5.29.3',
    "CDNUrl" = 'https://unpkg.com/antd@5.29.3/dist/antd.min.js'
WHERE "ID" = '91591953-db49-4e61-a81d-4f7755e2ff73'
  AND "Name" = 'antd';
