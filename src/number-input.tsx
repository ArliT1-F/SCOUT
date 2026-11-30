import React, {useEffect, useRef, useState} from 'react';

// A number field that lets the operator type. A controlled <input type="number"> that writes
// Number(value) on every keystroke cannot hold an in-between state: a lone "-" (the start of a
// negative radar pos_x / pos_y), or a field cleared to type a new value, reads as "" and was turned
// into 0 or a default at once, so the minus sign vanished and MR snapped back to 12 mid-edit. This
// keeps the text as typed while the field has focus and passes on only numbers that parse; leaving
// the field shows the value that was actually kept.
type Props=Omit<React.InputHTMLAttributes<HTMLInputElement>,'value'|'onChange'|'type'>&{
 value:number|null|undefined;
 /** Called with each finite number typed, or with undefined when the field is emptied and `allowEmpty` is set. */
 onValue:(value:number|undefined)=>void;
 allowEmpty?:boolean;
};
const show=(value:number|null|undefined)=>value===null||value===undefined||!Number.isFinite(value)?'':String(value);
export function NumberInput({value,onValue,allowEmpty=false,onFocus,onBlur,...rest}:Props){
 const [text,setText]=useState(show(value));
 const focused=useRef(false);
 // Follow the outside value (a reset, an import, another field) unless the operator is typing here.
 useEffect(()=>{if(!focused.current) setText(show(value))},[value]);
 return <input {...rest} type="number" value={text}
  onFocus={event=>{focused.current=true;onFocus?.(event)}}
  onBlur={event=>{focused.current=false;setText(show(value));onBlur?.(event)}}
  onChange={event=>{
   const raw=event.target.value;
   setText(raw);
   if(raw.trim()===''){if(allowEmpty) onValue(undefined);return}
   const parsed=Number(raw);
   if(Number.isFinite(parsed)) onValue(parsed);
  }}/>;
}
