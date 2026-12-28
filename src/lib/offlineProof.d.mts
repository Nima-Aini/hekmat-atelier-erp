export type Binding = { id:string; slot:number; generation:string; fingerprint:string };
export declare const proofDir:string;
export declare function matches(record:unknown,binding:Binding):boolean;
export declare function fresh(record:unknown,binding:Binding,boot:string,mtime:number,now:number,hours?:number):boolean;
