# camofox-plugins

Plugins for [camofox-browser](https://github.com/jo-inc/camofox-browser) 1.20.0 and later.

| Plugin | What it adds |
|---|---|
| [events](plugins/events/README.md) | Event queue per user, with a long-poll MCP tool and an SSE stream |
| [x](plugins/x/README.md) | Read and use an X account: posts, notifications, lists, direct messages, and events for what is new |

## Install

From a camofox-browser checkout:

```sh
node scripts/plugin.js install https://github.com/nayrosk/camofox-plugins
```

This copies every plugin into `plugins/` and enables it in `camofox.config.json`. Restart the server afterwards.

## License

[MIT](LICENSE)
