function InlineText({ text }) {
  const parts = String(text).split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g);

  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={`${part}-${index}`}>{part.slice(2, -2)}</strong>;
    }

    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={`${part}-${index}`}>{part.slice(1, -1)}</code>;
    }

    return part;
  });
}

export function SafeMessageContent({ content }) {
  const lines = String(content).split('\n');
  const blocks = [];
  let list = null;

  function flushList() {
    if (list) {
      blocks.push(list);
      list = null;
    }
  }

  lines.forEach((line, index) => {
    const unordered = line.match(/^\s*[-*]\s+(.+)/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.+)/);

    if (unordered || ordered) {
      const type = ordered ? 'ol' : 'ul';
      if (!list || list.type !== type) {
        flushList();
        list = { type, items: [] };
      }
      list.items.push((unordered || ordered)[1]);
      return;
    }

    flushList();
    if (line.trim()) {
      blocks.push({ type: 'p', text: line, key: index });
    }
  });
  flushList();

  return (
    <div className="safe-message-content">
      {blocks.map((block, index) => {
        if (block.type === 'p') {
          return <p key={`p-${block.key}`}><InlineText text={block.text} /></p>;
        }

        const ListTag = block.type;
        return (
          <ListTag key={`${block.type}-${index}`}>
            {block.items.map((item, itemIndex) => (
              <li key={`${item}-${itemIndex}`}><InlineText text={item} /></li>
            ))}
          </ListTag>
        );
      })}
    </div>
  );
}
