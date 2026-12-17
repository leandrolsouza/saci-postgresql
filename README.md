<p align="center">
  <img src="src-tauri/icons/icon.png" width="112" height="112" alt="">
</p>

<h1 align="center">Saci PostgreSQL</h1>

**English** · [Português (Brasil)](README.pt-BR.md)

Saci is a desktop PostgreSQL client prototype built with Tauri 2, React, CodeMirror, and `tokio-postgres`.

English is the default language. Choose **Português** or **English** in **Settings → General → Language**. The interface changes immediately and Saci saves the preference locally. Existing SQL, database values, and messages from PostgreSQL stay in their original language.

## Windows x64

Download the **setup.exe** installer from the [latest release](https://github.com/leandrolsouza/saci-postgresql/releases/latest). Windows may display an unknown publisher warning because the installer lacks an Authenticode certificate. Saci checks GitHub for updates before restoring tabs. Choose **Install now** to download, verify the Tauri signature and close Saci for installation, or **Later** to continue. Offline startup is supported.

See the [release guide](RELEASING.md) for versioning and signing.

## Screenshots

**SQL editor and results** · This query shows paid orders and revenue by city for a fictional bookstore.

![Table explorer, SQL query and results grid in the light theme](docs/screenshots/editor-en.png)

<details>
<summary>Compare scripts in the dark theme</summary>

The highlighted lines show a new minimum order value filter and a change from 10 to 20 orders.

![Two queries side by side with added and removed lines highlighted](docs/screenshots/compare-en.png)

</details>

## Run in development

Install Node.js and stable Rust 1.89 or later for profile file locking. On Windows, install Microsoft C++ Build Tools with the **Desktop development with C++** workload and WebView2. For other platforms, see [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```powershell
npm ci
npm run tauri dev
```

1. Open **Manage connections** in the top bar and choose **New connection**. Enter the host, port, database, username, and password, then select **Connect**. TLS uses the system trust store and verifies the server name. For Amazon RDS endpoints under `rds.amazonaws.com`, keep **Require TLS** selected to also use the bundled AWS root certificates. For a local instance configured without TLS, clear **Require TLS**.
2. Edit the sample SQL and click **Run** or press **Ctrl+Enter** (**⌘+Enter** on macOS). Saci runs the selection or the statement under the cursor. To run the entire editor, open the arrow beside **Run** and choose **Run script**, or press **Ctrl+Shift+Enter** (**⌘+Shift+Enter** on macOS).
3. Read the output in **Results**. For multiple outputs, switch between **Result 1**, **Result 2**, and subsequent tabs. **More** lists tabs that do not fit. With a result tab focused, use the left and right arrow keys to switch outputs.

Choose a theme in **Settings → Appearance**. Saci remembers your choice.

## Settings

Click the gear in the top bar or press **Ctrl+,** (**⌘+,** on macOS). Search by setting name or keyboard shortcut. Saci saves changes on this device.

Use **Ctrl++** or **Ctrl+=** to zoom in, **Ctrl+-** to zoom out and **Ctrl+0** to reset to 100%. On macOS use **⌘** instead of Ctrl. Zoom applies to the entire interface and is saved under **Appearance → Interface scale**.

- In **General**, choose your language and whether to restore tabs and reconnect profiles on startup. If you turn off tab restoration, save your SQL to the library or a file before closing Saci.
- In **Appearance**, choose light, dark or system theme and adjust interface scale. **SQL editor** controls typing preferences and **SQL formatting** sets the rules applied with **Shift+Alt+F**.
- **Results** sets grid limits and display formats. Per-tab limits take precedence. **Connections** sets defaults for new connections.
- In **Privacy**, manage workspace encryption and history retention. On Windows, **Updates** lets you toggle startup checks or use **Check now** to check for a release. Installation runs before tab restoration.

**Restore defaults** asks for confirmation and preserves profiles, encryption, history and open tabs.

## Saci AI

In the desktop app, open **Settings → Saci AI**. Choose Ollama, LM Studio, OpenAI, Gemini, Claude, Amazon Bedrock, Grok, OpenRouter or an OpenAI-compatible API. Enter the API base URL and key if needed, **Test & list models**, choose a chat model and **Save provider**. Saving the first provider enables AI. Saci stores API keys in the system keychain. If a key exceeds the keychain's entry size limit, Saci encrypts it locally with a key held in the system keychain. Remote providers require HTTPS and may charge for use.

**Amazon Bedrock (API key)** uses the regional [Converse API](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys-use.html). Enter the AWS region and a Bedrock API key. Listing uses `bedrock:ListFoundationModels` and `bedrock:ListInferenceProfiles`. You can also enter a compatible model or inference profile ID manually. The chat needs `bedrock:InvokeModel` and returns complete answers. Listing a model does not guarantee access.

1. Connect a database and open **Saci AI** from the top bar. Each connection starts in **Local only** mode, which permits loopback addresses. Verify that your server also runs inference locally. For an external provider, you can authorize cloud access for the active connection when saving the provider in **Settings → Saci AI**, or choose **Allow cloud** in the chat panel. The permission applies to all remote providers on that connection. Change or revoke access under **Context & privacy → Access**.
2. Click the shield next to the database to open **Context & privacy**. There, select metadata and enter business rules. Automatic selection considers table names and foreign keys. Mention a table with `@public.customers`. Metadata controls apply to the model context. PostgreSQL permissions determine which data can be read.
3. Choose the provider and model below the message box. The star follows the default provider. Refresh the list after installing a model. Saci remembers your choice per provider and connection. Ask “How many customers do we have?”, review the SQL and click **Run**. Enable **Auto-run** next to **Tools** (the **+** inside the message box) to run data requests automatically on this connection. Asking for SQL, explanations or corrections keeps the response available for review. Use the editor menu or **Tools** to explain, fix or optimize SQL and get index suggestions. Run **EXPLAIN** in the same tab before preparing a plan analysis.
4. **Run** opens the SQL in an editor tab and displays the result in the main grid. AI execution uses a separate read-only session. Follow up with “Group them by state” to reuse the tab. A new topic, a manual edit or a pinned tab opens a new tab. **View query** brings back the available preview without querying the database. **Run again** fetches fresh data.
5. Switch between the grid and a chart for compatible results from AI or manual SQL. Charts show up to 30 rows. Export the AI preview as CSV, XLSX or JSON without rerunning SQL. You can also compare two rows. Drag the panel divider to resize it. Double-click to restore its default width. Use **+** in the header to open a conversation tab. Switch tabs with the arrow keys. Close a tab with **×** or **Delete** and reopen it from **Recent conversations**. Encrypted profile history restores open tabs and the active conversation. The last 50 turns are shared across conversations in this session. Under **More options**, export the current conversation as Markdown or delete it. Metrics use preview rows in result order.

**Privacy.** The provider receives your question, rules, permitted metadata and up to six recent turns for the same model and context. Review SQL, errors and plans for sensitive data before sending. Attaching results shares up to 50 rows with the next message. Optional encrypted profile history keeps up to 50 turns, excluding grids and turns with attachments. Logging SQL to plain text query history is a separate option. Private tabs skip both histories. Local settings and business rules are unencrypted. Keep secrets out of them.

**Execution.** AI runs a single SELECT with supported functions and schema-qualified tables in an isolated read-only transaction. Editor transactions and temporary tables stay separate. Initial limits are 500 rows, 4 MiB of preview data and 30 seconds. A shorter profile timeout takes precedence. Use a least-privilege read account and trusted objects. Database views, types and extensions can run code. Verify the model's assumptions and SQL. Opening SQL in the editor uses the editor's normal execution policy.

## Connections and profiles

Fill out **New connection**, choose **Save as profile**, and enter a name. **Test connection** checks the current settings, including edits to existing profiles. Choose **Save and connect** to select the profile in the editor or **Save profile** to store it for later. If the database is unavailable after saving, you can retry with the saved profile. **Connections** shows the active database at the top and marks connected profiles under **Saved profiles**.

Saci stores connection settings in `connection-profiles.json` and passwords in Windows Credential Manager, macOS Keychain, or a Secret Service provider on Linux. Linux requires the service in the desktop session and D-Bus development libraries to build the backend.

## Backup and restore

The Windows x64 installer includes PostgreSQL 19.0 `pg_dump` and `pg_restore`. No PostgreSQL installation or PATH changes are required. On Linux and macOS, install compatible client tools on `PATH`. On any platform, you can override the default by setting `SACI_PG_BIN` to the absolute directory containing both tools before launching Saci. For TLS connections to Amazon RDS hosts under `rds.amazonaws.com`, backup and restore use the bundled AWS roots alongside system roots. Other TLS hosts require client tools supporting `sslrootcert=system`. Saci verifies the server name in both cases.

Right-click a connected database. **Quick backup** asks for a destination and writes a complete custom-format `.backup` archive at compression level 6. **Backup and restore** lets you choose structure, data or both, filter by schemas or tables and set compression from 0 (off) to 9. Files are unencrypted. Progress shows elapsed time and utility messages. The last 200 operations share SQL history retention, clearing and privacy settings.

To restore, open the destination database’s menu. Choose a trusted archive, select all or individual entries and type the database name. Include dependencies such as schemas, table definitions, data, sequences and indexes as needed. Use an empty database for full restores. Saci runs `pg_restore` in one transaction without dropping objects, reassigning owners or restoring grants. Read-only connections cannot restore.

## Schema comparison

In the desktop app, connect your databases and choose **Compare schemas** in the top bar, command palette or a schema's Explorer menu. Select the source (desired structure) and destination (where the script will run). Both schemas can share a connection. **Swap sides** reverses the direction and clears the previous comparison.

1. Choose **Compare** to read the committed structure of each database. The tab lists tables, columns, keys, constraints, indexes, views and sequences. Filters only change the visible rows. Selections apply across filters.
2. Review definitions side by side and inspect dependencies. Removals and potentially destructive conversions start unchecked. When a new column has one matching rename candidate, select its row and confirm **Use RENAME COLUMN** if they represent the same column.
3. Check **Migration SQL**. Missing prerequisites block generation. **Export SQL** saves a file and **Open in SQL editor** creates a tab connected to the destination. Neither action executes the migration.
4. To run the migration directly, choose **Synchronize**, review the destination, removals and SQL, type the exact destination database name and choose **Apply changes**. The app requires this confirmation in every environment. Read-only connections still allow review and export.

Saci rereads the catalogs, verifies the plan and applies the selected statements in one transaction on a dedicated session. It respects the connection's session and statement timeout limits and waits up to five seconds per lock. Compare again if the structure changed before validation. Avoid concurrent schema changes during execution.

Progress counts executed statements. Changes take effect at commit. If a statement fails, Saci attempts to roll back the entire transaction. If the connection drops or the commit outcome is uncertain, compare again before retrying. After commit, Saci refreshes Explorer and compares the schemas again. Unselected differences and items requiring manual review may remain.

Catalogs are read in separate transactions. Compare again if the catalog changes. The comparison ignores data, sequence counters, comments, privileges, ownership, tablespaces and column order. Options let you ignore names of equivalent constraints and indexes. Complex objects such as partitions and custom types may require manual review. Functions, triggers and access policies are outside the migration scope. Check external references, dependencies, casts, locks and view compatibility before running the entire script in a session without an open transaction. Test in development first.

### Snapshots, saved comparisons and Saci AI

Under **Source** or **Destination**, use the disk icon to save the current structure to a `.sacischema` file or the folder icon to open a file. Compare two files offline or combine one file with a database connection. Versioned JSON (up to 32 MiB) supports Git review. Snapshots contain schema metadata without table rows or connection credentials. Inspect views and defaults for sensitive literals before sharing. Keep separate database backups. Review SQL from files before running it. Export remains available and opening in the editor requires a connected destination. Direct synchronization requires live connections on both sides.

With two connected schemas in non-private mode, choose **Save comparison** and enter a name. Saci saves the direction, schema names, connection fingerprints and options locally. This preset excludes passwords, SQL, results and selected changes. Reconnect the databases and choose a name under **Saved comparisons** to restore, update or delete it. Choose **Compare** to read the current catalogs.

In the results, **Saci AI** can explain differences, assess risk, identify potential renames and suggest backfills. Choose the focused object, the selected changes or all differences. Inspect **Message to provider** before sending. The destination's provider takes precedence, followed by the source's provider or the default. Both connections' metadata permissions apply. Files require a local provider and cloud use requires permission on both sides. Analysis never executes suggestions or changes the script.

## Explorer and SQL editor

Right-click a regular or partitioned table and choose **Edit structure**. Edit columns, types, defaults, and table or column comments. Add or remove primary and foreign keys, UNIQUE and CHECK constraints, indexes, and triggers. For composite keys, select columns in order. New triggers call an existing function once per row.

Choose **Review changes** to inspect the SQL and target database. **Back** keeps the draft. **Apply changes** runs the statements in a separate transaction and refreshes the catalog. Dropping a column deletes its data and can remove dependent indexes and constraints.

**Explorer** lists connected databases and highlights the selected one. Click a database name or use **Tab connection** to select it. The header lets you filter tables and views, collapse all connections or refresh the catalog. Expand a schema to see tables and views, including materialized views. Expand an object to see columns, types and key indicators. Hover over a column for its full type, nullability and default.

Hover over a table or focus it with the keyboard to reveal its actions. Star a table or view to pin it to the connection. Favorites are saved in the workspace for non-private saved profiles. Other favorites and the six most recently opened objects are kept for the current connection only.

After creating or changing objects, choose **Refresh explorer** in the connection menu. This also refreshes autocomplete. The catalog uses a separate session and shows committed changes. Temporary tables remain available in the editor session where you created them.

Double-click a table or view to open its data in a tab on the original connection. Press **Enter** to open data or **Space** to expand columns. Navigate with **Previous page**, **Next page**, and **Rows per page**. Column headers offer sorting and filtering. Open a cell and choose **Filter by this value** to match its displayed value. PostgreSQL applies all active filters together before pagination. Click a filter to remove it. Saci restores the data source when you reopen a tab. Page, filters, and sorting last for the app session.

The editor suggests schemas, tables, views, and columns as you type. Press **Ctrl+Space** to open suggestions and **Tab** or **Enter** to accept one. Suggestions include columns from referenced tables and views, even after an alias. The editor quotes names when needed. Unqualified names follow the connection's initial `search_path`.

Use **Details and DDL** beside a table or view to inspect columns, keys, constraints, indexes, and structural DDL. **Find objects** searches tables, views and columns by name across open connections. In the editor, **Ctrl+K** (**⌘+K** on macOS) searches the tab's connection. **Ctrl+B** (**⌘+B**) opens the definition of a recognized reference under the cursor. After `JOIN ` or `ON `, autocomplete can suggest declared foreign key relationships, including aliases and composite keys.

## Query parameters

Write `:name` in a value position and press **Ctrl+Enter** (**⌘+Enter** on macOS). The dialog shows one field per distinct name in the selection or current statement. Run one parameterized statement at a time. PostgreSQL receives positional bindings separately from the SQL, including for execution plans. Parameters cannot replace table or column names or be mixed with `$1` placeholders.

```sql
SELECT *
FROM pedidos
WHERE cliente_id = :cliente
  AND data_pedido BETWEEN :inicio/*date=2026-12-01*/ AND :fim/*date=2026-12-31*/;
```

**Automatic** lets PostgreSQL infer a type from context. Choose Text, Number, Date or Boolean in the dialog, or add a comment after the first occurrence, such as `:cliente/*number=1024*/`, `:ativo/*boolean=false*/` or `:busca/*text*/`. Dates use ISO format in SQL. The dialog suggests dates for names such as `inicio` and `fim` and recognizes common casts like `::date`. Select **NULL** to distinguish a missing value from empty text.

Save the SQL in the query library to keep its types and defaults. Defaults are part of the SQL and can appear in history, so keep secrets out of them. **Remember values for this session** stores form entries in memory for the same SQL and connection until disconnect or app exit. Uncheck it and run again to forget the values. Results and plans can still display supplied values.

## Productivity

Open the command palette from **SQL** or with **Ctrl+Shift+P**. Use ⌘ instead of Ctrl on macOS. **Shift+Alt+F** formats the selection or document, **Ctrl+F** opens search and replace, and **Ctrl+O** and **Ctrl+S** open and save UTF-8 SQL files using native dialogs. The palette includes formatting preferences, script comparison and local syntax validation. The local parser can differ from PostgreSQL and does not resolve database objects. Server errors with a position highlight the original SQL. Hover over built-in functions for signatures and catalog descriptions.

**Ctrl+Shift+L** opens the query library. Save folders, tags, descriptions, favorites and optional connection associations. Mark a query as a snippet to suggest it in autocomplete. Explicitly saving private SQL creates a persistent copy. Library entries use workspace encryption when enabled. In the browser preview they last only until reload.

**Ctrl+Shift+H** opens history with filters for text, connection, dates, status and duration. Grouping combines identical SQL by connection and mode. Clearing history still applies to the chosen connection or all connections regardless of search filters.

Double-click a tab to rename it, drag to reorder within its pinned or unpinned group, or right-click to open commands. **Ctrl+Shift+A** searches tabs. Batch closing skips pinned tabs and checks all pending work before closing. **Ctrl+Shift+T** restores up to 20 recently closed non-private tabs without results or transactions.

Star a profile in Explorer to keep it near the top. **Saved connections** lists only disconnected profiles, with favorites first and recently used profiles next. **Import profiles** reads Saci JSON such as `connection-profiles.json`. Choose a profile and review its settings before saving. Credentials are ignored. The footer displays initial connection metadata, cursor position, results, pending work and active SQL session disconnections.

## Tabs, sessions, and transactions

**Tab connection** changes only the active query. The **+** button opens a query on the same connection. In Explorer, choose **New query** from a connection menu to open a tab on that connection. Select a saved profile in the top bar to connect directly or choose **New connection** to open the form.

**Run** shows the tab's database and profile. Choose an optional color in **Edit profile** to identify the environment on the tab and beside **Run**. **Results** and **Execution plan** show the source database of the last execution even after you switch connections.

Each tab retains its SQL, last output, and selected result. Each tab and connection pair has a separate PostgreSQL session. Switching back resumes that session, including temporary tables and transactions. Saci warns you if it detects an open transaction on the previous connection. **Disconnect** in the database menu ends its sessions. Tabs retain their selection so you can reconnect. Closing a tab ends its sessions.

The tab bar shows the active query's transaction status. Use **Commit** or **Rollback** to finish a transaction in that session. If PostgreSQL reports an aborted transaction, use **Rollback** before continuing. These controls preserve the displayed grid and plan. If the server prevents Saci from reading the status, the bar shows it as unavailable.

## History and panel layout

**Query history** shows submitted SQL, connection, time, duration, and status. Select an entry and choose **Open in new query** to recover the text. **Clear history** applies to the selected connection or all connections, depending on the filter. Retention defaults to 30 days. Change it in the panel or enter 0 to disable and clear history. The local `query-history.json` file holds up to 2,000 recent entries and 16 MiB of SQL text, including literal values.

Toggle Explorer from the top bar. Drag the vertical divider or focus it and use the left and right arrows to adjust the width. Double-click it or press **Enter** while focused to reset it. Saci restores the sidebar width and visibility when you reopen the app.

The editor starts at 40% of the available height and results at 60%. Drag the horizontal divider or use the arrow keys when focused. Double-click or press **Enter** to restore the 40/60 split. **Expand editor** and **Expand results** fill the query area. **Return to split view** restores the tab's proportions. Saci remembers the split and view mode for each tab.

## Cancellation and execution plans

Click **Cancel** in the running query's tab to request cancellation in that session. If the query finishes before the request arrives, Saci displays its result. If cancellation leaves an explicit transaction aborted, run `ROLLBACK` in the same tab.

Choose **EXPLAIN** for the estimated plan of the current statement or selection. Explore the operation tree, inspect estimates, or open the JSON returned by PostgreSQL. **EXPLAIN ANALYZE** asks for confirmation because it runs the statement to collect actual metrics, including buffer usage. Data changes can take effect. The plan and result grid remain available separately in the same tab.

## Results and export

Drag a column name to reorder it or focus it and press **Shift + ←** or **Shift + →**. Drag a divider to resize a column. Double-click the divider or focus it and press **Enter** to fit the header and displayed values. **Fit columns** adjusts all columns in the selected result.

Choose a result tab and select **Export CSV** to pick a filename and folder in the system dialog. The UTF-8 CSV includes column names and all rows of that result, separated by commas. A `NULL` becomes an unquoted empty field. An empty string becomes `""`. Large results use a temporary file during the session.

Drag across cells or use **Shift + arrows** and **Ctrl or ⌘ + C**. Copy uses visible columns in display order, including staged values. Replace `target_table` in copied INSERT statements when the source is unknown. Search filters loaded rows. Use **Columns** to toggle, freeze and format columns. Select a row number or press **Alt + Enter** in a cell for a vertical view. Open a cell to search JSON properties, copy paths or values, or follow a foreign key using saved values.

Choose CSV, XLSX or JSON to export the original query result including rows beyond the grid. JSON uses strings and nulls, with suffixes for duplicate keys. XLSX stores text, leaves nulls blank, uses `\E` for empty strings and doubles leading backslashes. XLSX import decodes these conventions. Check dates and formula values in the preview.

In an editable table tab choose **Import** to paste from Excel or load comma-separated UTF-8 CSV or the first XLSX sheet. Limits are 8 MiB and 200 changes per batch. Check headers, map fields and stage inserts. Review SQL before applying. The backend binds parameters and checks for concurrent changes.

### Bulk import with COPY

In the table actions, choose **Bulk import (COPY)** and select a local CSV, TSV or XLSX file. Check the preview, adjust the header setting and map or skip each field.

- **CSV and TSV**. Check the detected encoding (UTF-8 or Windows-1252) and delimiter (comma, semicolon, tab or pipe). Unquoted empty fields represent `NULL` and quoted empty fields represent empty strings.
- **XLSX**. Saci streams the first worksheet one row at a time and keeps the workbook's shared string dictionary in memory. It skips blank rows, treats missing cells as `NULL` and uses saved formula results. Errors in mapped cells reject the row and appear in the report with the original Excel row number. Progress is estimated from worksheet dimensions.

Saci streams batches through `COPY FROM STDIN` in a new SQL tab without a total file size or 200-row limit. Each record can contain up to 32 MiB of field data before conversion and 16,384 fields. **Create temporary table** copies the mapped column types without the original constraints or data. Query it in that tab before closing the session.

Saci commits valid rows at completion. Field count mismatches, data errors and immediate constraint violations appear in a TSV report with record numbers (including the header) and reasons. Save it before closing the dialog. Cancellation, malformed CSV or a failed transaction rolls back the entire load. PostgreSQL sequences may advance even on rolled-back attempts.

## Administration

### Permissions

Right-click a table in the explorer or press **Shift + F10** and choose **Permissions**. Select a role to inspect privilege sources and direct memberships. **Only with access** requires schema `USAGE` and at least one of the four listed operations, including column grants. The matrix shows privileges available without `SET ROLE`. It includes non-login roles and does not predict which rows RLS policies allow.

To change a grant, membership or login, or create a role, review the preview and choose **Open in SQL editor**. Run the statement in the new tab and commit any open transaction before reopening the matrix. Role changes apply across the cluster.

### Saci Performance

Open **Administration → Saci Performance** on a connected database with [pg_stat_statements](https://www.postgresql.org/docs/current/pgstatstatements.html) enabled. Saci only reads the extension. Click a column to rank visible statements by execution count, mean time, total time or shared blocks read. Entries are separate by role, query ID and nesting level. The monitor loads up to 10,000 entries by cumulative time. Private profiles hide SQL. Statements longer than 4,096 characters show a preview only.

Choose **Start period A** to use the latest refresh as a baseline. Refresh after a workload, then choose **Start period B**. Subsequent refreshes show B alongside A and the percentage change from A where defined. Compare similar durations for counts and totals. The monitor skips missing entries, detected resets and statements idle in both periods. **Show cumulative totals** ends the live comparison without deleting history or resetting PostgreSQL.

**Performance history** saves local captures when the monitor opens, on manual refresh, when you start A or B and once per minute during automatic refresh. Click **Refresh** at the end of a workload to save its final counters. After reopening Saci, reconnect to the same database and choose **Performance history**. Pick the start and end captures for each period, then **Compare**. Periods can be nonconsecutive. No collection runs while the monitor is closed.

Captures contain counters and query identifiers. SQL text comes from matching entries in the current report. Historical metrics remain available if the statement disappears or the extension becomes unavailable. History is separate by host, port, database, login, TLS and profile. Saci keeps up to 120 captures per connection and 256 MiB of capture data overall, subject to the shorter of the query history and profile retention periods. Private profiles and zero retention disable collection. **Clear history** inside Saci Performance removes only this connection's performance captures.

**Open in SQL editor** creates a tab on the source connection. Review the statement and replace normalized parameters such as `$1` before choosing **Analyze → EXPLAIN**. **Analyze with Saci AI** prepares the SQL and plan for review before sending. Edit the SQL in that same tab and run another EXPLAIN to **Compare plans** across revisions in the same session. Comparison requires recorded query history and a non-private tab.

### Sessions and storage

Expand **Administration** under a connected database. **Sessions** and **Locks** show the current or last SQL, query or state duration, transaction age and wait event. Follow waiting PID → blocker and select a PID to find its row. The monitor excludes its own catalog connection and refreshes every five seconds by default. Adjust or disable polling as needed. Paths are limited to 100 per session and 32 levels. PostgreSQL privileges affect visibility.

**Cancel query** interrupts active work. **Terminate session** disconnects the client and rolls back open work. Review the target and type the database name, a space and the PID. Polling pauses for confirmation. The backend checks the database, PID, backend start, state change and permissions again. Read-only profiles disable signals. Private profiles hide monitored SQL.

**Database health** includes server connection usage, database cache hits and transactions at least five minutes old. **Table storage** includes indexes and the latest manual or automatic maintenance. **Index usage** shows counters since statistics reset.

Expand **More objects** to search the additional catalog categories. Right-click a table or press **Shift + F10** for data, details, SQL templates, dependencies and the navigable relationship diagram. Replace the UPDATE template's `WHERE FALSE` with an explicit condition. Direct export reads the full table in a separate read-only transaction without uncommitted editor changes.

### Comparing plans

Run EXPLAIN or EXPLAIN ANALYZE twice for identical SQL in the same tab and connection. Open **Compare plans**. Each tab holds its ten latest history-eligible analyses in memory across queries. Enabling private mode, clearing history or changing retention clears comparisons. Disabling history excludes new plans.

Highlighted nodes include children and cost at least 50% of root cost. Δ is actual minus estimated rows per loop. Inclusive time multiplies average node time by loops and divides by root time. Parallel work can overlap. PostgreSQL block reads can be served by the OS cache. Check table size, selectivity and existing indexes before making changes.

## Workspace recovery and limits

Saci automatically saves open tabs, SQL, per-tab connections, connected profiles, column widths and order, and the active tab in `sql-workspace.json` in the app data directory. On startup it tries to reconnect previously connected profiles and restore tab associations. In older workspaces, tabs without a profile inherit the last saved global selection.

If reconnection fails, the query area shows the error. Retry from the tab selector or **Connections**. For a one-time connection, choose **Reconnect** in the tab selector to open the prefilled form and enter the password. Run restored SQL to see the saved column widths and order. **Reset widths** restores default widths in the current tab. Results and transactions last only for the session. By default, the workspace stores SQL as plain text, including literal values.

Full execution defaults to 500 displayed rows per statement and approximately 4 MiB per run. Adjust these limits in **Run options** per tab (1–5,000 rows and 1–16 MiB). **Quick preview** wraps a simple single-table SELECT in an outer SELECT with LIMIT. This also limits exports. Turn it off and rerun for complete results. Use ORDER BY with a unique key for stable ordering. The footer estimates PostgreSQL DataRow traffic, retained grid bytes and temporary file size.

## Protection and privacy

Open **Protection, privacy and limits** in the connection form. Disconnect a profile before changing its safeguards. Set an environment, request read-only sessions, configure query session limits and timeouts, and optionally require the database name for risky commands. Use appropriate PostgreSQL permissions. The parser checks submitted statements and cannot predict the effects of dynamic SQL or functions.

Closing a tab, disconnecting or quitting checks affected sessions, including previously selected connections. Review local grid drafts separately. Each commit or rollback takes effect immediately. An aborted transaction only offers rollback. An unknown state requires explicit confirmation to close.

The footer counts editor sessions per connection. Hover over the counter to see idle tabs. Optional idle release applies to auxiliary connections and sessions known to be stateless, such as sessions that only ran simple constant queries. A released session reconnects on demand.

Enable **Private tab** before entering sensitive SQL to omit the tab from recovery and skip new history entries. Saving a private profile or setting its history retention to zero removes that profile's history. The global retention period caps profile retention. **Encrypt workspace** protects the workspace file using AES-256-GCM with a key stored in the system keychain. Recovery requires access to this key. Query history remains a separate plain-text file.

Run `npm test`, `npm run test:e2e` (install Chromium with `npx playwright install chromium` or set `PLAYWRIGHT_CHANNEL=chrome`) and `cargo test --manifest-path src-tauri/Cargo.toml`. To include the database tests, set `SACI_QA_PORT` and `SACI_QA_PASSWORD` for a disposable local PostgreSQL instance with user `postgres` and database `saci_qa`, then append `-- --include-ignored` to the Rust test command.
