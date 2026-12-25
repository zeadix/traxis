# xvdata export

Export the messages of one channel over a time window as CSV or JSONL. The expression syntax is the one the query panel uses.

```sh
xvdata export <pkg> --channel N -o <out>
```

## Options

| Option | Description |
| --- | --- |
| ` --channel &lt;N&gt;` | Channel ID (required) |
| ` --t0 &lt;NS&gt;` | Start of the time window (nanosecond timestamp; default: the start of the package) |
| ` --t1 &lt;NS&gt;` | End of the time window (default: the end of the package) |
| ` --path &lt;a.b.0.c&gt;` | Path of the numeric field (default `__size`) |
| ` --filter &lt;EXPR&gt;` | Filter expression (empty means everything) |
| ` --fmt &lt;csv \| jsonl \| parquet&gt;` | Output format (default `csv`) |
| `-o,  --output &lt;out&gt;` | Output file (required) |
