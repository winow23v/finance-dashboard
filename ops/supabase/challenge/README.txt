Investment challenge (202612170001). PREPARED ONLY: the migration is applied by the owner, never by CI or a script here.
Order: back up, apply 202612170001_finance_challenge.sql, run verify-202612170001.sql, deploy the API, then Pages.
The earlier portfolio and paper-account tables are not read or written by it. Rollback: rollback-202612170001.sql
(export the two tables first when any member has joined; rolling back deletes every challenge record).
The API must be running (settlement sweep, every 60 s) to finish ended challenges; until then they stay "finalizing"
and the member keeps seeing the last valuation. Nothing is lost if the API is down: the sweep picks them up on return.
