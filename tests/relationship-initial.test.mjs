import { test } from 'node:test';
import assert from 'node:assert/strict';
import {relationshipInitials} from '../src/panel/relationship-initial.js';
import {initialRelationshipFields} from '../src/domain/relationship/values.js';

const pair={characterId:'role',targetId:'user'};
const reading={...pair,fields:{trust:42,liking:1,respect:-7},unobservedFields:['resentment']};
const state={...pair,stage:2,position:0.5,relationshipInputVersion:2,entries:[
    {...pair,kind:'baseline',field:'trust',value:37},
    {...pair,kind:'baseline',field:'liking',value:0},
    {...pair,kind:'baseline',field:'respect',value:-9},
    {...pair,kind:'event',field:'trust',before:37,after:42,delta:5}]};
const project=(journal=state,author)=>relationshipInitials({relationshipState:journal,authorRelationship:author},'role','user',reading);
test('初值取原始建档行而非当前分，保留实测零与负分，未测不产生增量',()=>{
    const before=structuredClone(state);
    const fields=project();
    assert.equal(fields.trust,37);
    assert.equal(fields.liking,0);
    assert.equal(fields.respect,-9);
    assert.equal(fields.attachment,0);
    assert.equal(fields.resentment,0);
    assert.deepEqual(state,before);
});
test('映射字段不补通用分，角色和玩家各自隔离',()=>{
    assert.equal(project(state,{state:pair,mappedFields:['respect']}).respect,undefined);
    assert.deepEqual(project({...state,targetId:'other'}),{});
    assert.deepEqual(project({...state,characterId:'other'}),{});
    assert.deepEqual(relationshipInitials({},'role','user',null),{});
});
test('只有确有阶段基准的旧档按旧规则展示，保留旧检查点',()=>{
    const legacy={...pair,stage:2,position:0.5,initialization:{quote:'相识多年',evidenceId:'old'},entries:[]};
    assert.equal(project(legacy).trust,initialRelationshipFields(2,0.5).trust);
    assert.equal(project({...state,entries:[]}).trust,0);
    assert.equal(project({...state,entries:[],restoredFields:{trust:-2}}).trust,-2);
});
