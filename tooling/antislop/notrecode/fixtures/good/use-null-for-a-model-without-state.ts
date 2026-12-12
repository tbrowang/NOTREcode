// A component without state: `Schema.Null`, with `init` returning `null`. A Model with fields stays a Struct.
const HomeDef = Html.component({ name: 'Home', model: Schema.Null, message: HomeMessage })
const CounterDef = Html.component({ name: 'Counter', model: Schema.Struct({ count: Schema.Number }) })
const Empty = Schema.Struct({})
