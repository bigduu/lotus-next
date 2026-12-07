# Browser shard timing seed

`browser-shard-timings.json` records median milliseconds per collected case
for each named project and test file, in the listed project order. The seed
comes from five successful, first-attempt GitHub Actions runs (listed in the
file), using elapsed time between consecutive Playwright line-reporter case
starts on its single worker, through the end of the browser suite. This is an
estimate of elapsed work, including fixture overhead; retries contribute time
when they appear in the log. It is not a timing budget or a coverage filter.

Refresh from representative successful runs as the suite changes. For each
run and project/file, divide elapsed work by the observed case count, then
take the median across runs. The planner uses the current collected case count
and defaults missing file/project estimates to two seconds per case. The
extra browser suites remain on shard 1, with 150 seconds reserved in the plan.

CI collects the untouched Playwright suite, lists the cases selected by each
plan, and compares all four actual reports to that exact partition. Keep
project names, jobs, auxiliary suites and report/receipt checks intact. After
a refresh compare the longest browser job and overall Feature acceptance
time, not runner-minute totals or the estimated weights alone.
