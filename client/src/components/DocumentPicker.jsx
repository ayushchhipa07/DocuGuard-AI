import { useRef } from 'react';

export const DOCUMENT_ACCEPT =
  '.pdf,.docx,.xlsx,.xls,.xlsm,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/vnd.ms-excel.sheet.macroEnabled.12';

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
