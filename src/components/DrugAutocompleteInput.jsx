import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api.js';

export default function DrugAutocompleteInput({
  id,
  token,
  value = '',
  onChange,
  onSelectSuggestion,
  placeholder = '',
  disabled = false,
  required = false,
  className = 'input',
  wrapperClassName = '',
  inputRef = null,
  minChars = 1,
  debounceMs = 260,
  limit = 10,
  skipWhenNumeric = false,
  dir = 'auto',
  maxLength = 120,
}) {
  const listboxId = useId();
  const containerRef = useRef(null);
  const internalInputRef = useRef(null);
  const abortRef = useRef(null);
  const debounceRef = useRef(null);
  const suppressNextFetchRef = useRef(false);

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [fetchedQuery, setFetchedQuery] = useState('');
  const [fetchError, setFetchError] = useState(null);

  function assignInputRef(node) {
    internalInputRef.current = node;
    if (!inputRef) return;
    if (typeof inputRef === 'function') {
      inputRef(node);
    } else {
      inputRef.current = node;
    }
  }

  // إغلاق القائمة عند النقر خارج الحقل
  useEffect(() => {
    function handleOutside(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setOpen(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
    };
  }, []);

  // تنظيف المؤقت وطلبات الشبكة عند إزالة المكون
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      abortRef.current?.abort();
    };
  }, []);

  function cancelPending() {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }

  function triggerSearch(rawVal) {
    cancelPending();
    const trimmed = String(rawVal ?? '').trim();

    if (!token || disabled || trimmed.length < minChars) {
      setLoading(false);
      setSuggestions([]);
      setFetchedQuery('');
      setFetchError(null);
      setOpen(false);
      setActiveIndex(-1);
      return;
    }

    if (skipWhenNumeric && /^\d+$/.test(trimmed)) {
      setLoading(false);
      setSuggestions([]);
      setFetchedQuery('');
      setFetchError(null);
      setOpen(false);
      setActiveIndex(-1);
      return;
    }

    setLoading(true);
    setFetchError(null);
    setOpen(true);

    debounceRef.current = setTimeout(async () => {
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await api.autocompleteDrugs(token, trimmed, {
          limit,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        const list = Array.isArray(res?.suggestions) ? res.suggestions : [];
        setSuggestions(list);
        setFetchedQuery(trimmed);
        setActiveIndex(list.length > 0 ? 0 : -1);
        setOpen(true);
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted) return;
        setSuggestions([]);
        setFetchedQuery(trimmed);
        setFetchError(err?.message || 'تعذر جلب الاقتراحات حاليًا.');
        setOpen(true);
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }, debounceMs);
  }

  function handleInputChange(event) {
    const nextVal = event.target.value;
    suppressNextFetchRef.current = false;
    onChange?.(nextVal);
    triggerSearch(nextVal);
  }

  function selectItem(item) {
    if (!item) return;
    cancelPending();
    suppressNextFetchRef.current = true;
    setLoading(false);
    setOpen(false);
    setActiveIndex(-1);
    if (onSelectSuggestion) {
      onSelectSuggestion(item);
    } else {
      onChange?.(item.tradeName || item.scientificName || '');
    }
  }

  function handleKeyDown(event) {
    if (!open) {
      if (event.key === 'ArrowDown' && suggestions.length > 0) {
        event.preventDefault();
        setOpen(true);
        setActiveIndex(0);
      }
      return;
    }

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (suggestions.length > 0) {
        setActiveIndex((prev) => (prev + 1) % suggestions.length);
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (suggestions.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
      }
    } else if (event.key === 'Enter') {
      if (activeIndex >= 0 && suggestions[activeIndex]) {
        event.preventDefault();
        selectItem(suggestions[activeIndex]);
      } else {
        setOpen(false);
      }
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setActiveIndex(-1);
    } else if (event.key === 'Tab') {
      setOpen(false);
      setActiveIndex(-1);
    }
  }

  const trimmedValue = String(value ?? '').trim();
  const showMenu =
    open &&
    !disabled &&
    trimmedValue.length >= minChars &&
    !(skipWhenNumeric && /^\d+$/.test(trimmedValue));

  const activeOptionId =
    showMenu && activeIndex >= 0 && suggestions[activeIndex]
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  return (
    <div className={`autocomplete-wrap${wrapperClassName ? ` ${wrapperClassName}` : ''}`} ref={containerRef}>
      <div className="autocomplete-input-box">
        <input
          ref={assignInputRef}
          id={id}
          className={className}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showMenu}
          aria-controls={showMenu ? listboxId : undefined}
          aria-activedescendant={activeOptionId}
          autoComplete="off"
          dir={dir}
          value={value}
          maxLength={maxLength}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            if (!suppressNextFetchRef.current && trimmedValue.length >= minChars && suggestions.length > 0) {
              setOpen(true);
            }
          }}
          placeholder={placeholder}
          disabled={disabled}
          required={required}
        />
        {loading && <span className="autocomplete-spinner" aria-hidden="true" />}
      </div>

      {showMenu && (
        <div className="autocomplete-menu" id={listboxId} role="listbox" aria-label="اقتراحات الأدوية">
          {loading && suggestions.length === 0 && (
            <div className="autocomplete-status" role="status" aria-live="polite">
              <span className="spinner" style={{ width: '16px', height: '16px', borderWidth: '2px' }} aria-hidden="true" />
              <span>جارٍ البحث في المخزون وRxNorm…</span>
            </div>
          )}

          {suggestions.map((item, index) => {
            const isActive = index === activeIndex;
            const showArabicSub =
              item.arabicName &&
              item.tradeName &&
              item.arabicName.trim().toLowerCase() !== item.tradeName.trim().toLowerCase();

            return (
              <button
                key={item.id ?? `${item.tradeName}-${index}`}
                id={`${listboxId}-opt-${index}`}
                type="button"
                role="option"
                aria-selected={isActive}
                className={`autocomplete-item${isActive ? ' is-active' : ''}`}
                onMouseEnter={() => setActiveIndex(index)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => selectItem(item)}
              >
                <div className="autocomplete-item-head">
                  <span className="autocomplete-title" dir="auto">
                    {item.tradeName}
                    {showArabicSub && (
                      <span className="autocomplete-ar-sub">({item.arabicName})</span>
                    )}
                  </span>
                  <span className={item.inInventory ? 'badge' : 'badge badge-muted'}>
                    {item.sourceLabel}
                  </span>
                </div>
                <div className="autocomplete-meta">
                  {item.scientificName && (
                    <span>
                      الاسم العلمي: <strong dir="auto">{item.scientificName}</strong>
                    </span>
                  )}
                  {item.activeIngredient && (
                    <span>
                      المادة الفعالة: <strong dir="auto">{item.activeIngredient}</strong>
                    </span>
                  )}
                  {item.strength && (
                    <span>
                      التركيز: <strong dir="ltr">{item.strength}</strong>
                    </span>
                  )}
                  {item.dosageForm && (
                    <span>الشكل: {item.dosageForm}</span>
                  )}
                </div>
              </button>
            );
          })}

          {!loading && fetchError && suggestions.length === 0 && (
            <div className="autocomplete-empty" role="status">
              تعذر جلب الاقتراحات حاليًا، يمكنك المتابعة بإدخال اسم الدواء يدويًا.
            </div>
          )}

          {!loading && !fetchError && fetchedQuery === trimmedValue && suggestions.length === 0 && (
            <div className="autocomplete-empty" role="status">
              لا توجد نتائج مطابقة لـ «{trimmedValue}» في المخزون أو RxNorm.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
