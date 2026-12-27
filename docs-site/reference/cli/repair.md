# xvdata repair

Recover a truncated central directory from intact local records in a single-file XVP. Reject damaged payloads and appended sidecar generations. Write a new file only after validation. The input remains intact.

```sh
xvdata repair <file.xvp> -o <new.xvp>
```

## Options

| Option | Description |
| --- | --- |
| `-o,  --output &lt;new.xvp&gt;` | New output file, must not exist |
