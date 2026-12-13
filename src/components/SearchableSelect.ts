import {
  Teleport,
  computed,
  defineComponent,
  h,
  nextTick,
  onBeforeUnmount,
  ref,
  watch,
  type PropType,
} from 'vue';
import { ChevronDown, Search, X } from 'lucide-vue-next';

export interface SearchableSelectOption {
  value: string;
  label: string;
  keywords?: string;
  disabled?: boolean;
  group?: string;
}

export interface SearchableSelectGroup {
  label: string;
  options: SearchableSelectOption[];
}

export interface SearchableSelectEmptyOption {
  value: string;
  label: string;
}

/** Reusable searchable combobox with a backing <select> for accessibility and form/test parity. */
let closeActiveSearchableSelect: (() => void) | null = null;

export default defineComponent({
  name: 'SearchableSelect',
  props: {
    modelValue: { type: String as PropType<string | undefined>, default: undefined },
    options: { type: Array as PropType<SearchableSelectOption[]>, default: () => [] },
    groups: { type: Array as PropType<SearchableSelectGroup[]>, default: () => [] },
    emptyOption: { type: Object as PropType<SearchableSelectEmptyOption | null>, default: null },
    placeholder: { type: String, default: '请选择...' },
    searchPlaceholder: { type: String, default: '输入关键字、编号或名称搜索...' },
    ariaLabel: { type: String, default: '' },
    title: { type: String, default: '' },
    disabled: { type: Boolean, default: false },
    maxVisible: { type: Number, default: 100 },
    menuMinWidth: { type: Number, default: 420 },
    actionMode: { type: Boolean, default: false },
    triggerClass: { type: String, default: '' },
  },
  emits: ['update:modelValue', 'select', 'change'],
  setup(props, { emit }) {
    const rootRef = ref<HTMLElement | null>(null);
    const triggerRef = ref<HTMLButtonElement | null>(null);
    const backingSelectRef = ref<HTMLSelectElement | null>(null);
    const menuRef = ref<HTMLElement | null>(null);
    const listRef = ref<HTMLElement | null>(null);
    const searchInputRef = ref<HTMLInputElement | null>(null);
    const optionButtonRefs = new Map<number, HTMLButtonElement>();
    const instanceCloser = (): void => {
      closeMenu(false);
    };

    const open = ref(false);
    const query = ref('');
    const activeIndex = ref(0);
    const uncontrolledValue = ref('');
    const menuStyle = ref<Record<string, string>>({});

    const currentValue = computed(() =>
      props.modelValue !== undefined ? props.modelValue : uncontrolledValue.value
    );

    const normalizedGroups = computed<SearchableSelectGroup[]>(() => {
      if (props.groups.length > 0) return props.groups;
      if (props.options.length === 0) return [];
      const grouped = new Map<string, SearchableSelectOption[]>();
      const ungrouped: SearchableSelectOption[] = [];
      for (const opt of props.options) {
        if (opt.group) {
          const list = grouped.get(opt.group) ?? [];
          list.push(opt);
          grouped.set(opt.group, list);
        } else {
          ungrouped.push(opt);
        }
      }
      const result: SearchableSelectGroup[] = [];
      if (ungrouped.length > 0) result.push({ label: '', options: ungrouped });
      for (const [label, opts] of grouped) result.push({ label, options: opts });
      return result;
    });

    const allOptions = computed<SearchableSelectOption[]>(() => {
      const list: SearchableSelectOption[] = [];
      if (props.emptyOption) {
        list.push({ value: props.emptyOption.value, label: props.emptyOption.label });
      }
      for (const grp of normalizedGroups.value) {
        for (const opt of grp.options) list.push(opt);
      }
      return list;
    });

    const selectedOption = computed(
      () => allOptions.value.find((opt) => opt.value === currentValue.value) ?? null
    );

    const displayLabel = computed(() => {
      if (props.actionMode) return props.emptyOption?.label || props.placeholder;
      if (selectedOption.value) return selectedOption.value.label;
      if (currentValue.value) return `${currentValue.value}（已失效）`;
      return props.emptyOption?.label || props.placeholder;
    });

    const isPlaceholderShown = computed(() => {
      if (props.actionMode) return true;
      if (!currentValue.value) return true;
      return props.emptyOption ? currentValue.value === props.emptyOption.value : false;
    });

    const searchTerms = computed(() =>
      query.value
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
    );

    function matchesSearch(opt: SearchableSelectOption, groupLabel: string): boolean {
      if (searchTerms.value.length === 0) return true;
      const haystack = `${opt.label} ${opt.value} ${opt.keywords ?? ''} ${groupLabel}`.toLowerCase();
      return searchTerms.value.every((term) => haystack.includes(term));
    }

    const filteredResult = computed(() => {
      const cap = Math.max(20, props.maxVisible);
      const groupsOut: SearchableSelectGroup[] = [];
      const flatVisible: SearchableSelectOption[] = [];
      let totalMatched = 0;

      if (!props.actionMode && props.emptyOption && searchTerms.value.length === 0) {
        const emptyOpt: SearchableSelectOption = {
          value: props.emptyOption.value,
          label: props.emptyOption.label,
        };
        totalMatched += 1;
        flatVisible.push(emptyOpt);
        groupsOut.push({ label: '', options: [emptyOpt] });
      }

      for (const grp of normalizedGroups.value) {
        const matchedInGroup: SearchableSelectOption[] = [];
        for (const opt of grp.options) {
          if (!matchesSearch(opt, grp.label)) continue;
          totalMatched += 1;
          if (flatVisible.length < cap) {
            matchedInGroup.push(opt);
            flatVisible.push(opt);
          }
        }
        if (matchedInGroup.length > 0) {
          groupsOut.push({ label: grp.label, options: matchedInGroup });
        }
      }

      return {
        groups: groupsOut,
        flat: flatVisible,
        totalMatched,
        truncatedCount: Math.max(0, totalMatched - flatVisible.length),
      };
    });

    function updateMenuPosition(): void {
      const trigger = triggerRef.value;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const viewportW = window.innerWidth || 1280;
      const viewportH = window.innerHeight || 800;
      const maxCap = Math.min(680, Math.max(240, viewportW - 24));
      const width = Math.min(Math.max(rect.width || 240, props.menuMinWidth), maxCap);
      const left = Math.max(12, Math.min(rect.left, viewportW - width - 12));
      const spaceBelow = viewportH - rect.bottom - 12;
      const spaceAbove = rect.top - 12;
      const placeAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
      const availableSpace = Math.max(120, (placeAbove ? spaceAbove : spaceBelow) - 8);
      const maxHeight = Math.min(400, availableSpace);

      menuStyle.value = {
        position: 'fixed',
        left: `${Math.round(left)}px`,
        width: `${Math.round(width)}px`,
        maxHeight: `${Math.round(maxHeight)}px`,
        ...(placeAbove
          ? { bottom: `${Math.round(viewportH - rect.top + 4)}px`, top: 'auto' }
          : { top: `${Math.round(rect.bottom + 4)}px`, bottom: 'auto' }),
      };
    }

    function resetActiveIndex(): void {
      const firstEnabled = filteredResult.value.flat.findIndex((o) => !o.disabled);
      activeIndex.value = firstEnabled >= 0 ? firstEnabled : 0;
    }

    function openMenu(): void {
      if (props.disabled) return;
      if (closeActiveSearchableSelect && closeActiveSearchableSelect !== instanceCloser) {
        closeActiveSearchableSelect();
      }
      closeActiveSearchableSelect = instanceCloser;
      query.value = '';
      resetActiveIndex();
      open.value = true;
      updateMenuPosition();
      void nextTick(() => {
        updateMenuPosition();
        searchInputRef.value?.focus();
      });
    }

    function closeMenu(restoreFocus = false): void {
      if (!open.value) return;
      open.value = false;
      query.value = '';
      if (closeActiveSearchableSelect === instanceCloser) {
        closeActiveSearchableSelect = null;
      }
      if (restoreFocus) triggerRef.value?.focus();
    }

    function toggleMenu(): void {
      if (open.value) closeMenu();
      else openMenu();
    }

    function commitSelection(value: string): void {
      uncontrolledValue.value = value;
      emit('update:modelValue', value);
      emit('select', value);

      const selectEl = backingSelectRef.value;
      if (selectEl) {
        selectEl.value = value;
        emit('change', { target: selectEl, currentTarget: selectEl } as unknown as Event);
      }

      if (props.actionMode) {
        uncontrolledValue.value = '';
        emit('update:modelValue', '');
        if (selectEl) selectEl.value = '';
      }
      closeMenu(true);
    }

    function onNativeChange(event: Event): void {
      const selectEl = event.target as HTMLSelectElement | null;
      if (!selectEl) return;
      const value = selectEl.value;
      uncontrolledValue.value = value;
      emit('update:modelValue', value);
      emit('select', value);
      emit('change', event);
      if (props.actionMode) {
        uncontrolledValue.value = '';
        emit('update:modelValue', '');
        selectEl.value = '';
      }
      closeMenu(false);
    }

    function clearSelection(): void {
      commitSelection(props.emptyOption?.value ?? '');
    }

    function moveActive(delta: number): void {
      const flat = filteredResult.value.flat;
      if (!flat.some((o) => !o.disabled)) return;
      let idx = activeIndex.value;
      for (let step = 0; step < flat.length; step += 1) {
        idx = (idx + delta + flat.length) % flat.length;
        if (!flat[idx]?.disabled) {
          activeIndex.value = idx;
          void nextTick(() => {
            optionButtonRefs.get(idx)?.scrollIntoView?.({ block: 'nearest' });
          });
          return;
        }
      }
    }

    function handleSearchKeydown(event: KeyboardEvent): void {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveActive(1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveActive(-1);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        const atActive = filteredResult.value.flat[activeIndex.value];
        const chosen =
          atActive && !atActive.disabled
            ? atActive
            : filteredResult.value.flat.find((o) => !o.disabled);
        if (chosen && !chosen.disabled) commitSelection(chosen.value);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      }
    }

    function handleGlobalKeydown(event: KeyboardEvent): void {
      if (!open.value || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation?.();
      event.stopPropagation();
      closeMenu(true);
    }

    function handleGlobalPointerDown(event: MouseEvent): void {
      if (!open.value) return;
      const target = event.target as Node | null;
      if (!target) return;
      if (rootRef.value?.contains(target) || menuRef.value?.contains(target)) return;
      closeMenu();
    }

    function handleGlobalScrollOrResize(event: Event): void {
      if (!open.value) return;
      const target = event.target as Node | null;
      if (target && menuRef.value?.contains(target)) return;
      updateMenuPosition();
    }

    watch(query, () => {
      resetActiveIndex();
    });

    watch(
      () => props.disabled,
      (isDisabled) => {
        if (isDisabled) closeMenu(false);
      }
    );

    watch(
      currentValue,
      (val) => {
        if (backingSelectRef.value && backingSelectRef.value.value !== val) {
          backingSelectRef.value.value = val;
        }
      },
      { flush: 'post' }
    );

    watch(open, (isOpen) => {
      if (isOpen) {
        window.addEventListener('mousedown', handleGlobalPointerDown, true);
        window.addEventListener('keydown', handleGlobalKeydown, true);
        window.addEventListener('scroll', handleGlobalScrollOrResize, true);
        window.addEventListener('resize', handleGlobalScrollOrResize);
      } else {
        window.removeEventListener('mousedown', handleGlobalPointerDown, true);
        window.removeEventListener('keydown', handleGlobalKeydown, true);
        window.removeEventListener('scroll', handleGlobalScrollOrResize, true);
        window.removeEventListener('resize', handleGlobalScrollOrResize);
      }
    });

    onBeforeUnmount(() => {
      if (closeActiveSearchableSelect === instanceCloser) {
        closeActiveSearchableSelect = null;
      }
      window.removeEventListener('mousedown', handleGlobalPointerDown, true);
      window.removeEventListener('keydown', handleGlobalKeydown, true);
      window.removeEventListener('scroll', handleGlobalScrollOrResize, true);
      window.removeEventListener('resize', handleGlobalScrollOrResize);
    });

    return () => {
      optionButtonRefs.clear();
      const nativeOptions = [
        ...(props.emptyOption
          ? [h('option', { value: props.emptyOption.value }, props.emptyOption.label)]
          : []),
        ...(!props.actionMode && currentValue.value && !selectedOption.value
          ? [h('option', { value: currentValue.value }, `${currentValue.value}（已失效）`)]
          : []),
        ...normalizedGroups.value.map((grp, grpIdx) => {
          const optNodes = grp.options.map((opt, optIdx) =>
            h(
              'option',
              { key: `native-${grpIdx}-${optIdx}-${opt.value}`, value: opt.value, disabled: opt.disabled },
              opt.label
            )
          );
          return grp.label ? h('optgroup', { label: grp.label }, optNodes) : optNodes;
        }),
      ];

      const showClear =
        !props.actionMode &&
        Boolean(props.emptyOption) &&
        Boolean(currentValue.value) &&
        currentValue.value !== props.emptyOption?.value &&
        !props.disabled;

      const selectedHiddenByCap =
        !props.actionMode &&
        Boolean(selectedOption.value) &&
        filteredResult.value.truncatedCount > 0 &&
        !filteredResult.value.flat.some((o) => o.value === selectedOption.value?.value);

      let runningFlatIndex = 0;

      const popover = open.value
        ? h(
            Teleport,
            { to: 'body' },
            [
              h(
                'div',
                {
                  ref: menuRef,
                  class: 'searchable-select__popover',
                  style: menuStyle.value,
                  role: 'dialog',
                  'aria-label': props.ariaLabel ? `${props.ariaLabel}选项搜索` : '搜索选项',
                },
                [
                  h('div', { class: 'searchable-select__search-wrap' }, [
                    h(Search, { size: 12, class: 'searchable-select__search-icon' }),
                    h('input', {
                      ref: searchInputRef,
                      type: 'text',
                      class: 'mini-input searchable-select__search',
                      value: query.value,
                      placeholder: props.searchPlaceholder,
                      'aria-label': '过滤选项关键字',
                      onInput: (e: Event) => {
                        query.value = (e.target as HTMLInputElement).value;
                      },
                      onKeydown: handleSearchKeydown,
                    }),
                    query.value
                      ? h(
                          'button',
                          {
                            type: 'button',
                            class: 'searchable-select__search-clear',
                            'aria-label': '清空过滤词',
                            onClick: () => {
                              query.value = '';
                              searchInputRef.value?.focus();
                            },
                          },
                          [h(X, { size: 11 })]
                        )
                      : null,
                  ]),
                  h('div', { ref: listRef, class: 'searchable-select__list', role: 'listbox' }, [
                    selectedHiddenByCap && selectedOption.value
                      ? h(
                          'div',
                          { class: 'searchable-select__pinned-current' },
                          `当前已选：${selectedOption.value.label}`
                        )
                      : null,
                    filteredResult.value.groups.length > 0
                      ? filteredResult.value.groups.map((grp, grpIdx) => [
                          grp.label
                            ? h('div', { class: 'searchable-select__group-label' }, grp.label)
                            : null,
                          ...grp.options.map((opt, optIdx) => {
                            const flatIdx = runningFlatIndex;
                            runningFlatIndex += 1;
                            const isSelected = !props.actionMode && opt.value === currentValue.value;
                            const isActive = flatIdx === activeIndex.value;
                            return h(
                              'button',
                              {
                                key: `pop-${grpIdx}-${optIdx}-${opt.value}`,
                                ref: (el) => {
                                  if (el) optionButtonRefs.set(flatIdx, el as HTMLButtonElement);
                                },
                                type: 'button',
                                role: 'option',
                                class: [
                                  'searchable-select__option',
                                  {
                                    'is-selected': isSelected,
                                    'is-active': isActive,
                                    'is-disabled': opt.disabled,
                                  },
                                ],
                                'aria-selected': isSelected,
                                disabled: opt.disabled,
                                onMouseenter: () => {
                                  if (!opt.disabled) activeIndex.value = flatIdx;
                                },
                                onClick: () => commitSelection(opt.value),
                              },
                              opt.label
                            );
                          }),
                        ])
                      : h(
                          'div',
                          { class: 'searchable-select__empty' },
                          `没有匹配「${query.value}」的可选项`
                        ),
                    filteredResult.value.truncatedCount > 0
                      ? h(
                          'div',
                          { class: 'searchable-select__truncated' },
                          `还有 ${filteredResult.value.truncatedCount} 项未显示，请继续输入关键字缩小范围`
                        )
                      : null,
                  ]),
                ]
              ),
            ]
          )
        : null;

      return h(
        'div',
        {
          ref: rootRef,
          class: ['searchable-select', { 'is-disabled': props.disabled, 'has-clear': showClear }],
        },
        [
          h(
            'button',
            {
              ref: triggerRef,
              type: 'button',
              class: [
                'mini-select',
                'searchable-select__trigger',
                props.triggerClass,
                { 'is-placeholder': isPlaceholderShown.value, 'is-open': open.value },
              ],
              title: props.title || displayLabel.value,
              disabled: props.disabled,
              'aria-haspopup': 'listbox',
              'aria-expanded': open.value,
              onClick: toggleMenu,
            },
            [
              h('span', { class: 'searchable-select__value' }, displayLabel.value),
              h('span', { class: 'searchable-select__icons' }, [
                h(ChevronDown, { size: 12, class: 'searchable-select__chevron' }),
              ]),
            ]
          ),
          showClear
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'searchable-select__clear',
                  title: '清空选择',
                  'aria-label': '清空选择',
                  onClick: (e: MouseEvent) => {
                    e.stopPropagation();
                    clearSelection();
                  },
                },
                [h(X, { size: 11 })]
              )
            : null,
          h(
            'select',
            {
              ref: backingSelectRef,
              class: 'searchable-select__native',
              tabindex: -1,
              'aria-label': props.ariaLabel || undefined,
              disabled: props.disabled,
              value: currentValue.value,
              onChange: onNativeChange,
            },
            nativeOptions
          ),
          popover,
        ]
      );
    };
  },
});
