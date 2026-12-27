# camofox-plugins

Plugins for [camofox-browser](https://github.com/jo-inc/camofox-browser) 1.20.0 and later.

[![A new post reaches the agent as an event, then the agent likes it and replies](docs/demo.gif)](docs/demo.mp4)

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

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/plugins-dark.svg">
  <img alt="The agent calls the x plugin, which drives a logged-in browser page on x.com. New posts go through the events plugin back to the agent." src="docs/plugins-light.svg">
</picture>

The x plugin keeps a page open on your account and uses it for every call. Its watcher puts new posts, notifications and messages in the queue of the events plugin, where the agent waits for them. In a live test, a post reached the agent 31 seconds after it was published.

Automating an account can get it suspended. Use one you can afford to lose.

## License

[MIT](LICENSE)
