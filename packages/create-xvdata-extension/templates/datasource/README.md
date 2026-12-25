# csv-source

A data source extension: type `csv:<url>` in the viewer's address bar and the file becomes a
replayable data source. The first line is the header; one column is time in seconds (named
`t`, `time`, `timestamp` or `stamp`), every other column becomes a field of one JSON topic.

```csv
t,speed_kph,steering_deg
0.0,0.0,-0.5
0.1,0.3,-0.6
```

It needs `network` to download the file, and the manifest lists where it may connect
(`hosts`). Rows must be sorted by time; rows older than the previous one are dropped.
