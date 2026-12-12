// `Schema.Struct({})` as a component Model: `{}` accepts any value, so the Model type checks nothing.
const HomeDef = Html.component({ name: 'Home', model: Schema.Struct({}), message: HomeMessage })
