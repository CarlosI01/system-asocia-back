import { AppDataSource } from './database'

// TypeORM CLI exige un único export por archivo de DataSource. Este adaptador
// permite ejecutar migraciones sin cambiar el export usado por la aplicación.
export default AppDataSource
