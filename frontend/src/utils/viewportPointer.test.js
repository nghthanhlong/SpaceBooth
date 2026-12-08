import {describe,it,expect} from 'vitest';
import {viewportPointer} from './viewportPointer';
describe('full viewport hand pointer',()=>{
  it('reaches the bottom of the browser even below the camera',()=>{
    expect(viewportPointer({x:1,y:1},1920,1080)).toEqual({x:1919,y:1079});
    expect(viewportPointer({x:0,y:0},1920,1080)).toEqual({x:0,y:0});
    expect(viewportPointer({x:.5,y:.5},1920,1080)).toEqual({x:959.5,y:539.5});
  });
  it('clamps tracking overshoot and uses current dimensions after resize',()=>{
    expect(viewportPointer({x:-.1,y:1.1},800,600)).toEqual({x:0,y:599});
    expect(viewportPointer({x:1,y:1},400,900)).toEqual({x:399,y:899});
  });
  it('rejects missing tracking or unavailable viewport dimensions',()=>{
    expect(viewportPointer(null,100,100)).toBeNull();
    expect(viewportPointer({x:NaN,y:.5},100,100)).toBeNull();
    expect(viewportPointer({x:.5,y:.5},0,100)).toBeNull();
  });
});
