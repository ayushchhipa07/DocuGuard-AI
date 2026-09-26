import { useRef } from 'react';

export const DOCUMENT_ACCEPT =
  '.pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function DocumentPicker({ onSelect, className = 'button button--primary', children }) {
  const inputRef = useRef(null);

  return (
    <>
      <input
        ref={inputRef}
        className="visually-hidden"
        type="file"
        accept={DOCUMENT_ACCEPT}
        multiple
        tabIndex={-1}
        onChange={(event) => {
          onSelect(event.target.files);
          event.target.value = '';
        }}
      />
      <button className={className} type="button" onClick={() => inputRef.current?.click()}>
        {children}
      </button>
    </>
  );
}
