# xvdata export-mcap

Export an XVP package (or a time window / a set of topics) to a standard MCAP file. Message bytes and schemas pass through untouched — hand the file to any Foxglove / ROS toolchain. Video tracks (raw frame encodings) are not exported.

```sh
xvdata export-mcap <pkg-dir|pkg.xvp> -o <out.mcap>
```

## Options

| Option | Description |
| --- | --- |
| ` --t0 &lt;NS&gt;` | Start of the time window (nanosecond timestamp; default: the start of the package) |
| ` --t1 &lt;NS&gt;` | End of the time window (default: the end of the package) |
| ` --topics &lt;a,b,c&gt;` | Topic list (comma separated; default = all non-video channels) |
| `-o,  --output &lt;out.mcap&gt;` | Output file (required) |
