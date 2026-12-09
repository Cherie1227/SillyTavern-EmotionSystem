import test from 'node:test';
import assert from 'node:assert/strict';
import { authorRelationshipField, primaryRelationshipLedger, relationshipReadouts } from '../dashboard/author-readouts.js';
import { relationshipStateLabel } from '../src/panel/relationship-state-label.js';
import { readRelationshipStatus } from '../src/judge/relationship-status.js';

test('关系页合并作者原文与手工账本，保留零分、分母、百分比、阶段和文字进度', () => {
    const readings = [
        { key: '心动值', rawText: '４／１００' }, { key: '真爱值', rawText: '0/100' },
        { key: '攻略值', rawText: '27%' }, { key: '累计相处', rawText: '第4天/30天' },
        { key: '约定', stageName: '重逢' }, { key: '无本轮读数' },
    ];
    const saved = [{ key: '回响', value: 0, denominator: 20 }, { key: '心动值', value: 4 }];
    const defined = [{ key: '回响', range: [0, 20] }, { key: '未读取的手工项目', range: [0, 50] }];
    const author = { characterId: 'actor', targetId: 'player', readings };
    const rows = relationshipReadouts(author, saved, defined, 'actor', 'player');
    assert.deepEqual(rows.map(({key, amount, suffix}) => [key,amount,suffix]), [
        ['心动值','4',' / 100'], ['真爱值','0',' / 100'], ['攻略值','27','%'],
        ['累计相处','第4天/30天',''], ['约定','重逢',''], ['回响','0',' / 20'],
    ]);
    assert.equal(rows.at(-1).fromCurrent, false);
    assert.deepEqual(relationshipReadouts(author, [], defined, 'another', 'player'), []);
    assert.deepEqual(relationshipReadouts(author, [], defined, 'actor', 'other'), []);
});

test('作者规则冻结后保留实际入账值及单位，选择当前阶段所属的账本', () => {
    const readings = [{ key:'温度', rawText:'60/700' }];
    const saved = [{ key:'温度', value:35, rawText:'35%', unit:'%' }];
    const defined = [{ key:'第一套', stages:[{ name:'熟识' }] }, { key:'另一套', stages:[{ name:'重逢' }] }];
    assert.deepEqual(relationshipReadouts({ readings }, saved, defined, 'actor', 'player'),
        [{ key:'温度', amount:'35', suffix:'%', fromCurrent:false }]);
    assert.equal(primaryRelationshipLedger(readings, saved, defined, '重逢'), '另一套');
});

test('接管后的刻度、单位和档位来自作者，未知范围仍显示原始读数', () => {
    const author = { authorScale:true, mappedFields:['liking'] };
    assert.deepEqual(authorRelationshipField(author,'liking',{range:[0,1000],stageName:'相契'},760),
        {label:'760',level:'相契',range:[0,1000],rangeLabel:'0 至 1000',position:0.76});
    assert.deepEqual(authorRelationshipField(author,'liking',{unit:'%'},0),
        {label:'0%',level:null,range:null,rangeLabel:'',position:null});
    assert.equal(authorRelationshipField(author,'trust',{},76),null);
});

test('关系页和判定卡保留当下称谓和标准身份，旧记录及后来的离婚照常显示', () => {
    const frame = { currentUserId:'player', currentUserName:'林澄', current:[],
        roles:[{ characterId:'actor', name:'席云岑', modules:['relationship'],
            materials:['身份：{{user}}的丈夫'] }] };
    const original = readRelationshipStatus(frame, 'actor');
    assert.equal(relationshipStateLabel(original.states[0]), '丈夫（配偶） · 婚姻已确立');
    frame.current.push({ messageRef:'event', speakerId:'actor', text:'席云岑与林澄已经离婚了。' });
    const later = readRelationshipStatus(frame, 'actor', original);
    assert.equal(relationshipStateLabel(later.states[0]), '前配偶 · 已离婚');
    assert.equal(relationshipStateLabel({ ...later.states[0], cardTitle:'丈夫' }), '前配偶 · 已离婚');
    assert.equal(relationshipStateLabel({ line:'family', identity:'亲属', cardTitle:'亲生父亲', label:'家属身份已确立' }),
        '亲生父亲（亲属） · 家属身份已确立');
    assert.equal(relationshipStateLabel({ line:'card-role:潮汐见证人', identity:'潮汐见证人', label:'潮汐见证人' }), '潮汐见证人');
    assert.equal(relationshipStateLabel({ line:'acquaintance', identity:'熟人', label:'熟识' }), '熟识');
    assert.equal(relationshipStateLabel({ line:'marriage', identity:'配偶', label:'婚姻已确立' }), '配偶 · 婚姻已确立');
});
