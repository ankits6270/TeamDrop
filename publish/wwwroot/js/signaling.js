// Connection IDs come from SignalR. Reconnecting always registers the new ID.
export const hub = new signalR.HubConnectionBuilder()
    .withUrl(document.querySelector('#app').dataset.hub)
    .withAutomaticReconnect({ nextRetryDelayInMilliseconds: ctx => Math.min(15000, 1000 * (ctx.previousRetryCount + 1)) })
    .configureLogging(signalR.LogLevel.Warning)
    .build();

export const invoke = (method, ...args) => hub.invoke(method, ...args);
