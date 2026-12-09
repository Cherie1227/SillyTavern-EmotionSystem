export function createAnimaSlicePicker({ jsx, jsxs }, useState) {
    function SliceRow({ offer, index, disabled, checked, onCheck }) {
        const [open, setOpen] = useState(false);
        const title = '切片 ' + (index + 1);
        const first = offer.startFloor + 1;
        const last = offer.endFloor + 1;
        const floors = Number.isSafeInteger(offer.startFloor) && Number.isSafeInteger(offer.endFloor)
            ? first === last ? '第 ' + first + ' 楼' : '第 ' + first + '–' + last + ' 楼'
            : null;
        return jsxs('li', {
            className: 'anima-slice-row',
            children: [
                jsx('label', {
                    className: 'anima-slice-check',
                    children: jsx('input', {
                        type: 'checkbox', disabled, checked,
                        'aria-label': '选择' + title,
                        onChange: event => onCheck(offer.messageRef, event.target.checked),
                    }),
                }),
                jsxs('details', {
                    onToggle: event => setOpen(event.currentTarget.open),
                    children: [
                        jsxs('summary', {
                            children: [
                                jsx('span', { children: title }),
                                floors && jsx('small', { children: floors }),
                            ],
                        }),
                        open && jsx('p', { className: 'anima-slice-text', children: offer.text }),
                    ],
                }),
            ],
        });
    }

    return function AnimaSlicePicker({ offers, selected, disabled, onSelect }) {
        const chosen = new Set(selected);
        const allSelected = selected.length === offers.length;
        function selectOne(ref, checked) {
            onSelect(checked ? [...selected, ref] : selected.filter(item => item !== ref));
        }
        return jsxs('fieldset', {
            className: 'anima-slice-picker',
            children: [
                jsx('legend', { children: '关系背景切片（选填）' }),
                jsx('small', { children: '勾选重点关系背景。留空也会使用全部可用切片建档。' }),
                jsxs('div', {
                    className: 'anima-slice-toolbar',
                    children: [
                        jsx('button', {
                            type: 'button',
                            disabled,
                            onClick: () => onSelect(allSelected ? [] : offers.map(offer => offer.messageRef)),
                            children: allSelected ? '取消全选' : '全选',
                        }),
                        jsx('span', {
                            'aria-live': 'polite', children: '已选 ' + selected.length + ' / ' + offers.length,
                        }),
                    ],
                }),
                jsx('ul', {
                    className: 'anima-slice-list',
                    children: offers.map((offer, index) => jsx(SliceRow, {
                        offer, index, disabled, checked: chosen.has(offer.messageRef), onCheck: selectOne,
                    }, offer.messageRef)),
                }),
            ],
        });
    };
}
