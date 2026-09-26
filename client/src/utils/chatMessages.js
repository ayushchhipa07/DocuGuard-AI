export function updateMessage(messages, messageId, update) {
  return messages.map((message) => {
    if (message.id !== messageId) return message;
    return typeof update === 'function'
      ? update(message)
      : { ...message, ...update };
  });
}
